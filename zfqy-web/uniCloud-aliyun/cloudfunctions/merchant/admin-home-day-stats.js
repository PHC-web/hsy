'use strict';

/**
 * 首页「数据统计」按天落库：
 * - 夜间分步只算前一天（缺日才 backfill）
 * - 每月 1 日分步校正上月
 * - 读路径只拼日表，不扫交易大表
 */

const ALLTIME_DAY_KEY = '__alltime__';
const JOB_REDIS_KEY = 'hsy:admin:home:daystats:job:v1';
const HISTORY_JOB_REDIS_KEY = 'hsy:admin:home:daystats:history:v1';
const HISTORY_RUN_LOCK_KEY = 'hsy:admin:home:daystats:history:lock:v1';
const JOB_REDIS_EX_SEC = 7 * 24 * 3600;
const HISTORY_JOB_REDIS_EX_SEC = 30 * 24 * 3600;
/** 单次自动批跑时间预算（毫秒），留余量给网关/云函数超时 */
const HISTORY_BATCH_BUDGET_MS = 200000;
const HISTORY_BATCH_MAX_STEPS = 40;
const HISTORY_RUN_LOCK_TTL_SEC = 280;
const MONTH_CORRECT_DONE_KEY = 'hsy:admin:home:daystats:month_correct_done:v1';
const MONTH_CORRECT_DONE_EX_SEC = 40 * 24 * 3600;
/** 系统启用日起（北京）；历史回填默认起点 */
const DEFAULT_HISTORY_FROM_DAY = '2026-04-01';
/** 单次 history tick 最多跳过已存在天数（仅 day_key 点查，避免一次拖太久） */
const HISTORY_SKIP_EXISTING_BATCH = 40;

const TRADE_TYPE_DEFS = [
	{ key: '06', label: '贷记卡(06)' },
	{ key: '31', label: '白条(31)' },
	{ key: '05', label: '借记卡(05)' },
	{ key: '04', label: '银联未优惠(04)' },
	{ key: '02', label: '微信(02)' },
	{ key: '01', label: '支付宝(01)' },
	{ key: 'other', label: '其他(虚拟的)' }
];
const TRADE_TYPE_KEYS = TRADE_TYPE_DEFS.map((x) => x.key);
const TRADE_TYPE_KEY_SET = new Set(TRADE_TYPE_KEYS);

const STEPS = [
	'flow',
	'trade_type',
	'merchants',
	'recharge_refund',
	'exchange',
	'upsert',
	'rebuild_ranges'
];

function round2(n) {
	const x = Number(n);
	if (!Number.isFinite(x)) return 0;
	return Number(x.toFixed(2));
}

function emptyTradeType() {
	const o = {};
	for (const k of TRADE_TYPE_KEYS) o[k] = { count: 0, amount: 0 };
	return o;
}

function normalizeTradeTypeMap(raw) {
	const out = emptyTradeType();
	const src = raw && typeof raw === 'object' ? raw : {};
	for (const k of TRADE_TYPE_KEYS) {
		const row = src[k] || {};
		out[k] = {
			count: Math.max(0, Math.floor(Number(row.count || 0))),
			amount: round2(row.amount || 0)
		};
	}
	return out;
}

function normalizeTrendTradeType(row = {}) {
	if (String(row.trade_type || '') === 'virtual') return 'other';
	const code = String(row.paychannel || '').trim().slice(0, 8);
	if (TRADE_TYPE_KEY_SET.has(code)) return code;
	return 'other';
}

function emptyDayMetrics() {
	return {
		flow_amount: 0,
		trade_count: 0,
		trade_type: emptyTradeType(),
		bind_count: 0,
		recharge_merchant_count: 0,
		recharge_amount: 0,
		refund_amount: 0,
		exchange_count: 0,
		exchange_net_amount: 0
	};
}

function metricsFromDoc(doc) {
	const base = emptyDayMetrics();
	if (!doc || typeof doc !== 'object') return base;
	return {
		flow_amount: round2(doc.flow_amount || 0),
		trade_count: Math.max(0, Math.floor(Number(doc.trade_count || 0))),
		trade_type: normalizeTradeTypeMap(doc.trade_type),
		bind_count: Math.max(0, Math.floor(Number(doc.bind_count || 0))),
		recharge_merchant_count: Math.max(0, Math.floor(Number(doc.recharge_merchant_count || 0))),
		recharge_amount: round2(doc.recharge_amount || 0),
		refund_amount: round2(doc.refund_amount || 0),
		exchange_count: Math.max(0, Math.floor(Number(doc.exchange_count || 0))),
		exchange_net_amount: round2(doc.exchange_net_amount || 0)
	};
}

function addMetrics(a, b, sign = 1) {
	const s = Number(sign) || 1;
	const left = metricsFromDoc(a);
	const right = metricsFromDoc(b);
	const trade_type = emptyTradeType();
	for (const k of TRADE_TYPE_KEYS) {
		trade_type[k] = {
			count: Math.max(0, left.trade_type[k].count + s * right.trade_type[k].count),
			amount: round2(left.trade_type[k].amount + s * right.trade_type[k].amount)
		};
	}
	return {
		flow_amount: round2(left.flow_amount + s * right.flow_amount),
		trade_count: Math.max(0, left.trade_count + s * right.trade_count),
		trade_type,
		bind_count: Math.max(0, left.bind_count + s * right.bind_count),
		recharge_merchant_count: Math.max(0, left.recharge_merchant_count + s * right.recharge_merchant_count),
		recharge_amount: round2(left.recharge_amount + s * right.recharge_amount),
		refund_amount: round2(left.refund_amount + s * right.refund_amount),
		exchange_count: Math.max(0, left.exchange_count + s * right.exchange_count),
		exchange_net_amount: round2(left.exchange_net_amount + s * right.exchange_net_amount)
	};
}

function dayKeyToRangeMs(dayKey) {
	const key = String(dayKey || '').trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
	const start = Date.parse(`${key}T00:00:00+08:00`);
	if (!Number.isFinite(start)) return null;
	return { start, end: start + 86400000 - 1 };
}

function shiftDayKey(dayKey, deltaDays) {
	const range = dayKeyToRangeMs(dayKey);
	if (!range) return '';
	return shDayKeyFromTs(range.start + Number(deltaDays || 0) * 86400000);
}

function shDayKeyFromTs(ts) {
	const fmt = new Intl.DateTimeFormat('en-CA', {
		timeZone: 'Asia/Shanghai',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	});
	return fmt.format(new Date(Number(ts || 0)));
}

function listDayKeysEndingYesterday(count, nowTs) {
	const yesterday = shDayKeyFromTs(Number(nowTs) - 86400000);
	const n = Math.max(1, Math.floor(Number(count) || 1));
	const keys = [];
	for (let i = n - 1; i >= 0; i -= 1) {
		keys.push(shiftDayKey(yesterday, -i));
	}
	return keys.filter(Boolean);
}

function listMonthDayKeys(ym) {
	const key = String(ym || '').trim();
	if (!/^\d{4}-\d{2}$/.test(key)) return [];
	const start = Date.parse(`${key}-01T00:00:00+08:00`);
	if (!Number.isFinite(start)) return [];
	const [ys, ms] = key.split('-');
	let y = Number(ys);
	let m = Number(ms) + 1;
	if (m > 12) {
		m = 1;
		y += 1;
	}
	const next = Date.parse(`${y}-${String(m).padStart(2, '0')}-01T00:00:00+08:00`);
	const out = [];
	for (let t = start; t < next; t += 86400000) {
		out.push(shDayKeyFromTs(t));
	}
	return out;
}

function prevYm(nowTs) {
	const { y, m } = (() => {
		const s = shDayKeyFromTs(nowTs);
		return { y: Number(s.slice(0, 4)), m: Number(s.slice(5, 7)) };
	})();
	let py = y;
	let pm = m - 1;
	if (pm < 1) {
		pm = 12;
		py -= 1;
	}
	return `${py}-${String(pm).padStart(2, '0')}`;
}

function isFirstDayOfMonthShanghai(nowTs) {
	return shDayKeyFromTs(nowTs).endsWith('-01');
}

function nextStep(step) {
	const idx = STEPS.indexOf(step);
	if (idx < 0) return STEPS[0];
	if (idx >= STEPS.length - 1) return 'done';
	return STEPS[idx + 1];
}

function createAdminHomeDayStatsApi(deps) {
	const {
		db,
		merchantCollection,
		withdrawCollection,
		operationLogCollection,
		uniPayOrderCollection,
		buildCardRecordAlignedTradeBaseWhere,
		adminMapCardAlignDevices,
		runMachineTradeAggregateCardAligned,
		adminAggregateTradeTypeStatsCardAligned,
		adminHomeRedisSetLiveAndLast,
		redisKeyAdminHomeTrend,
		redisKeyAdminHomeTrendLast,
		REDIS_EX_ADMIN_HOME_TREND_SEC,
		redisH5,
		nowTs,
		safeText
	} = deps;

	const col = db.collection('hsy-admin-home-day-stats');
	const _ = db.command;

	async function getJobByKey(key) {
		const raw = await redisH5.h5RedisGetJson(key);
		return raw && typeof raw === 'object' ? raw : null;
	}

	async function setJobByKey(key, job, exSec) {
		await redisH5.h5RedisSetJson(
			key,
			Object.assign({}, job || {}, { updatedAt: nowTs() }),
			exSec || JOB_REDIS_EX_SEC
		);
	}

	async function clearJobByKey(key) {
		await redisH5.h5RedisDel(key);
	}

	async function getJob() {
		return getJobByKey(JOB_REDIS_KEY);
	}

	async function setJob(job) {
		return setJobByKey(JOB_REDIS_KEY, job, JOB_REDIS_EX_SEC);
	}

	async function clearJob() {
		return clearJobByKey(JOB_REDIS_KEY);
	}

	async function getHistoryJob() {
		return getJobByKey(HISTORY_JOB_REDIS_KEY);
	}

	async function setHistoryJob(job) {
		return setJobByKey(HISTORY_JOB_REDIS_KEY, job, HISTORY_JOB_REDIS_EX_SEC);
	}

	async function clearHistoryJob() {
		return clearJobByKey(HISTORY_JOB_REDIS_KEY);
	}

	function countDaysInclusive(fromDay, toDay) {
		const a = dayKeyToRangeMs(fromDay);
		const b = dayKeyToRangeMs(toDay);
		if (!a || !b || b.start < a.start) return 0;
		return Math.floor((b.start - a.start) / 86400000) + 1;
	}

	function historyProgress(job) {
		const fromDay = String((job && job.fromDay) || DEFAULT_HISTORY_FROM_DAY);
		const toDay = String((job && job.toDay) || '');
		const dayKey = String((job && job.dayKey) || fromDay);
		const totalDays = countDaysInclusive(fromDay, toDay);
		const doneBefore = countDaysInclusive(fromDay, shiftDayKey(dayKey, -1));
		const processedDays = Math.max(0, Number((job && job.processedDays) || 0));
		const skippedDays = Math.max(0, Number((job && job.skippedDays) || 0));
		return {
			mode: 'history',
			fromDay,
			toDay,
			dayKey,
			step: (job && job.step) || '',
			force: !!(job && job.force),
			totalDays,
			approxDayIndex: Math.min(totalDays, Math.max(0, doneBefore + 1)),
			processedDays,
			skippedDays,
			updatedAt: Number((job && job.updatedAt) || 0) || 0
		};
	}

	async function getDayDoc(dayKey) {
		const key = String(dayKey || '').trim();
		if (!key) return null;
		const res = await col.where({ day_key: key }).limit(1).get();
		return ((res && res.data) || [])[0] || null;
	}

	async function listDayDocs(dayKeys) {
		const keys = (Array.isArray(dayKeys) ? dayKeys : []).map((x) => String(x || '').trim()).filter(Boolean);
		if (!keys.length) return [];
		const map = new Map();
		const chunkSize = 50;
		for (let i = 0; i < keys.length; i += chunkSize) {
			const chunk = keys.slice(i, i + chunkSize);
			const res = await col.where({ day_key: _.in(chunk) }).limit(chunk.length).get();
			for (const row of res.data || []) {
				map.set(String(row.day_key), row);
			}
		}
		return keys.map((k) => map.get(k) || null);
	}

	async function findOldestMissingDay(lookback = 30) {
		const keys = listDayKeysEndingYesterday(lookback, nowTs());
		const docs = await listDayDocs(keys);
		for (let i = 0; i < keys.length; i += 1) {
			if (!docs[i]) return keys[i];
		}
		return '';
	}

	function buildRangeKeys(rangeType) {
		const type = String(rangeType || '30d').trim() || '30d';
		const now = nowTs();
		const yesterday = shDayKeyFromTs(now - 86400000);
		if (type === 'week') {
			const keys = listDayKeysEndingYesterday(7, now);
			return {
				type: 'week',
				keys,
				labels: keys.map((d) => d.slice(5)),
				startTs: dayKeyToRangeMs(keys[0])?.start || 0,
				endTs: dayKeyToRangeMs(keys[keys.length - 1])?.end || 0
			};
		}
		if (type === 'month') {
			// 自然月：当月 1 日～昨天（月初当天尚无完整日时 categories 为空）
			const today = shDayKeyFromTs(now);
			const ym = today.slice(0, 7);
			const monthKeys = listMonthDayKeys(ym).filter((d) => d <= yesterday);
			return {
				type: 'month',
				keys: monthKeys,
				labels: monthKeys.map((d) => d.slice(5)),
				startTs: monthKeys.length ? dayKeyToRangeMs(monthKeys[0])?.start || 0 : 0,
				endTs: monthKeys.length
					? dayKeyToRangeMs(monthKeys[monthKeys.length - 1])?.end || 0
					: 0
			};
		}
		const keys = listDayKeysEndingYesterday(30, now);
		return {
			type: '30d',
			keys,
			labels: keys.map((d) => d.slice(5)),
			startTs: dayKeyToRangeMs(keys[0])?.start || 0,
			endTs: dayKeyToRangeMs(keys[keys.length - 1])?.end || 0
		};
	}

	function assembleTrendPayload(rangeType, dayDocs, allTimeDoc) {
		const range = buildRangeKeys(rangeType);
		const byKey = new Map();
		(Array.isArray(dayDocs) ? dayDocs : []).forEach((doc) => {
			if (doc && doc.day_key) byKey.set(String(doc.day_key), metricsFromDoc(doc));
		});
		const allTime = metricsFromDoc(allTimeDoc);

		const categories = [];
		const dailyFlow = [];
		const newBindMerchantCount = [];
		const rechargeMerchantCount = [];
		const rechargeAmount = [];
		const refundAmount = [];
		const exchangeCount = [];
		const exchangeNetAmount = [];
		const dayTradeTypeCount = {};
		const dayTradeTypeAmount = {};
		const rangeTradeTypeStats = emptyTradeType();

		range.keys.forEach((d, idx) => {
			const m = byKey.get(d) || emptyDayMetrics();
			categories.push(range.labels[idx] || d);
			dailyFlow.push(m.flow_amount);
			newBindMerchantCount.push(m.bind_count);
			rechargeMerchantCount.push(m.recharge_merchant_count);
			rechargeAmount.push(m.recharge_amount);
			refundAmount.push(m.refund_amount);
			exchangeCount.push(m.exchange_count);
			exchangeNetAmount.push(m.exchange_net_amount);
			dayTradeTypeCount[d] = {};
			dayTradeTypeAmount[d] = {};
			for (const k of TRADE_TYPE_KEYS) {
				dayTradeTypeCount[d][k] = m.trade_type[k].count;
				dayTradeTypeAmount[d][k] = m.trade_type[k].amount;
				rangeTradeTypeStats[k].count += m.trade_type[k].count;
				rangeTradeTypeStats[k].amount = round2(
					rangeTradeTypeStats[k].amount + m.trade_type[k].amount
				);
			}
		});

		const tradeTypeCountSeries = TRADE_TYPE_DEFS.map((x) => ({
			type: x.key,
			label: x.label,
			data: range.keys.map((d) => Number((dayTradeTypeCount[d] && dayTradeTypeCount[d][x.key]) || 0))
		}));
		const tradeTypeAmountSeries = TRADE_TYPE_DEFS.map((x) => ({
			type: x.key,
			label: x.label,
			data: range.keys.map((d) =>
				round2((dayTradeTypeAmount[d] && dayTradeTypeAmount[d][x.key]) || 0)
			)
		}));

		const totalFlow = round2(dailyFlow.reduce((s, n) => s + Number(n || 0), 0));
		const totalTradeCount = range.keys.reduce((s, d) => {
			const m = byKey.get(d) || emptyDayMetrics();
			return s + m.trade_count;
		}, 0);

		return {
			categories,
			fromDayStats: true,
			tradeTypeStats: TRADE_TYPE_DEFS.map((item) => {
				const cur = rangeTradeTypeStats[item.key] || { count: 0, amount: 0 };
				const all = allTime.trade_type[item.key] || { count: 0, amount: 0 };
				return {
					type: item.key,
					label: item.label,
					count: Number(cur.count || 0),
					amount: round2(cur.amount || 0),
					allTimeCount: Number(all.count || 0),
					allTimeAmount: round2(all.amount || 0)
				};
			}),
			summary: {
				totalFlow,
				allTimeTotalFlow: allTime.flow_amount,
				totalBindMerchantCount: newBindMerchantCount.reduce((s, n) => s + Number(n || 0), 0),
				totalRechargeMerchantCount: rechargeMerchantCount.reduce((s, n) => s + Number(n || 0), 0),
				allTimeBindMerchantCount: allTime.bind_count,
				allTimeRechargeMerchantCount: allTime.recharge_merchant_count,
				totalRechargeAmount: round2(rechargeAmount.reduce((s, n) => s + Number(n || 0), 0)),
				totalRefundAmount: round2(refundAmount.reduce((s, n) => s + Number(n || 0), 0)),
				allTimeRechargeAmount: allTime.recharge_amount,
				allTimeRefundAmount: allTime.refund_amount,
				totalExchangeCount: exchangeCount.reduce((s, n) => s + Number(n || 0), 0),
				totalExchangeNetAmount: round2(exchangeNetAmount.reduce((s, n) => s + Number(n || 0), 0)),
				allTimeExchangeCount: allTime.exchange_count,
				allTimeExchangeNetAmount: allTime.exchange_net_amount,
				totalTradeCount,
				allTimeTradeCount: allTime.trade_count,
				totalTradeAmount: totalFlow,
				allTimeTradeAmount: allTime.flow_amount
			},
			series: {
				dailyFlow,
				newBindMerchantCount,
				rechargeMerchantCount,
				rechargeAmount,
				refundAmount,
				exchangeCount,
				exchangeNetAmount,
				tradeTypeCountSeries,
				tradeTypeAmountSeries
			}
		};
	}

	async function buildTrendFromDayStats(rangeType) {
		const range = buildRangeKeys(rangeType);
		const [dayDocs, allTimeDoc] = await Promise.all([
			listDayDocs(range.keys),
			getDayDoc(ALLTIME_DAY_KEY)
		]);
		return assembleTrendPayload(range.type, dayDocs, allTimeDoc);
	}

	async function rebuildTrendRanges(rangeTypes) {
		const types =
			Array.isArray(rangeTypes) && rangeTypes.length
				? rangeTypes.map((x) => String(x || '').trim()).filter(Boolean)
				: ['week', 'month', '30d'];
		const out = {};
		for (const rangeType of types) {
			if (rangeType === 'today') {
				out[rangeType] = false;
				continue;
			}
			const payload = await buildTrendFromDayStats(rangeType);
			await adminHomeRedisSetLiveAndLast(
				redisKeyAdminHomeTrend(rangeType),
				redisKeyAdminHomeTrendLast(rangeType),
				payload,
				REDIS_EX_ADMIN_HOME_TREND_SEC
			);
			out[rangeType] = true;
		}
		return out;
	}

	async function upsertDayDoc(dayKey, metrics, source) {
		const now = nowTs();
		const body = Object.assign(metricsFromDoc(metrics), {
			day_key: String(dayKey),
			source: String(source || 'daily'),
			update_time: now
		});
		const existing = await getDayDoc(dayKey);
		if (existing && existing._id) {
			await col.doc(existing._id).update(body);
			return { old: metricsFromDoc(existing), neu: metricsFromDoc(body) };
		}
		await col.add(Object.assign({}, body, { create_time: now }));
		return { old: emptyDayMetrics(), neu: metricsFromDoc(body) };
	}

	async function upsertAllTimeDelta(oldMetrics, newMetrics) {
		const existing = await getDayDoc(ALLTIME_DAY_KEY);
		const base = existing ? metricsFromDoc(existing) : emptyDayMetrics();
		const next = addMetrics(addMetrics(base, oldMetrics, -1), newMetrics, 1);
		const now = nowTs();
		const body = Object.assign(next, {
			day_key: ALLTIME_DAY_KEY,
			source: 'meta',
			update_time: now
		});
		if (existing && existing._id) {
			await col.doc(existing._id).update(body);
		} else {
			await col.add(Object.assign({}, body, { create_time: now }));
		}
		return body;
	}

	async function recomputeAllTimeFromDays() {
		const pageSize = 100;
		let skip = 0;
		let acc = emptyDayMetrics();
		for (;;) {
			const res = await col
				.where({ day_key: _.neq(ALLTIME_DAY_KEY) })
				.field({
					flow_amount: true,
					trade_count: true,
					trade_type: true,
					bind_count: true,
					recharge_merchant_count: true,
					recharge_amount: true,
					refund_amount: true,
					exchange_count: true,
					exchange_net_amount: true
				})
				.skip(skip)
				.limit(pageSize)
				.get();
			const rows = res.data || [];
			for (const row of rows) acc = addMetrics(acc, row, 1);
			if (rows.length < pageSize) break;
			skip += pageSize;
			if (skip >= 5000) break;
		}
		const now = nowTs();
		const existing = await getDayDoc(ALLTIME_DAY_KEY);
		const body = Object.assign(acc, {
			day_key: ALLTIME_DAY_KEY,
			source: 'meta',
			update_time: now
		});
		if (existing && existing._id) await col.doc(existing._id).update(body);
		else await col.add(Object.assign({}, body, { create_time: now }));
		return body;
	}

	async function computeFlow(dayKey) {
		const range = dayKeyToRangeMs(dayKey);
		if (!range) throw new Error('invalid dayKey');
		const cardBase = await buildCardRecordAlignedTradeBaseWhere(_);
		if (!cardBase || !cardBase.ok) {
			return { flow_amount: 0, trade_count: 0 };
		}
		const $ = db.command.aggregate;
		const extras = [{ create_time: _.gte(range.start) }, { create_time: _.lte(range.end) }];
		const parts = await adminMapCardAlignDevices(cardBase, async (deviceId) => {
			try {
				const agg = await runMachineTradeAggregateCardAligned([deviceId], extras, (pipe) =>
					pipe.group({ _id: null, count: $.sum(1), amount: $.sum('$amount') })
				);
				const row = ((agg && agg.data) || [])[0] || {};
				return {
					count: Number(row.count || 0),
					amount: Number(row.amount || 0)
				};
			} catch (e) {
				console.error('computeFlow device', deviceId, e);
				return { count: 0, amount: 0 };
			}
		});
		let trade_count = 0;
		let flow_amount = 0;
		for (const p of parts || []) {
			trade_count += Number(p.count || 0);
			flow_amount += Number(p.amount || 0);
		}
		return {
			flow_amount: round2(flow_amount),
			trade_count: Math.max(0, Math.floor(trade_count))
		};
	}

	async function computeTradeType(dayKey) {
		const range = dayKeyToRangeMs(dayKey);
		if (!range) throw new Error('invalid dayKey');
		const cardBase = await buildCardRecordAlignedTradeBaseWhere(_);
		const trade_type = emptyTradeType();
		if (!cardBase || !cardBase.ok) return { trade_type };
		const pack = await adminAggregateTradeTypeStatsCardAligned(cardBase, [
			{ create_time: _.gte(range.start) },
			{ create_time: _.lte(range.end) }
		]);
		for (const row of pack.rows || []) {
			const k = normalizeTrendTradeType(row);
			trade_type[k].count += Number(row.count || 0);
			trade_type[k].amount = round2(trade_type[k].amount + Number(row.amount || 0));
		}
		return { trade_type: normalizeTradeTypeMap(trade_type) };
	}

	async function computeMerchants(dayKey) {
		const range = dayKeyToRangeMs(dayKey);
		if (!range) throw new Error('invalid dayKey');
		const bindSeen = new Set();
		let skip = 0;
		const pageSize = 1000;
		for (;;) {
			const r = await merchantCollection
				.where(_.and([{ bind_time: _.gte(range.start) }, { bind_time: _.lte(range.end) }]))
				.field({ _id: true, user_id: true, device_id: true })
				.orderBy('bind_time', 'asc')
				.skip(skip)
				.limit(pageSize)
				.get();
			const rows = r.data || [];
			for (const m of rows) {
				if (!String(m.user_id || '').trim()) continue;
				if (!String(m.device_id || '').trim()) continue;
				bindSeen.add(String(m.user_id || m._id));
			}
			if (rows.length < pageSize) break;
			skip += pageSize;
			if (skip >= 20000) break;
		}

		const rechargeUsers = new Set();
		const payRes = await uniPayOrderCollection
			.where(
				_.and([
					{ type: 'h5_quota_recharge' },
					{ status: 1 },
					{ user_order_success: true },
					{ is_deleted: _.neq(true) },
					{ pay_date: _.gte(range.start) },
					{ pay_date: _.lte(range.end) }
				])
			)
			.field({ user_id: true, out_trade_no: true })
			.limit(20000)
			.get();
		for (const row of payRes.data || []) {
			const uid = String(row.user_id || '').trim();
			if (uid) rechargeUsers.add(uid);
		}

		return {
			bind_count: bindSeen.size,
			recharge_merchant_count: rechargeUsers.size
		};
	}

	async function computeRechargeRefund(dayKey) {
		const range = dayKeyToRangeMs(dayKey);
		if (!range) throw new Error('invalid dayKey');
		let recharge_amount = 0;
		const rechargeSeen = new Set();
		const payRes = await uniPayOrderCollection
			.where(
				_.and([
					{ type: 'h5_quota_recharge' },
					{ status: 1 },
					{ user_order_success: true },
					{ is_deleted: _.neq(true) },
					{ pay_date: _.gte(range.start) },
					{ pay_date: _.lte(range.end) }
				])
			)
			.field({ out_trade_no: true, order_no: true, total_fee: true })
			.limit(20000)
			.get();
		(payRes.data || []).forEach((row, idx) => {
			const bizNo = safeText(row.out_trade_no || row.order_no || '', 80) || `rc_${idx}`;
			if (rechargeSeen.has(bizNo)) return;
			rechargeSeen.add(bizNo);
			recharge_amount += Number(row.total_fee || 0) / 100;
		});

		let refund_amount = 0;
		const refundSeen = new Set();
		const logRes = await operationLogCollection
			.where(
				_.and([
					{ action: 'h5_refund_reset' },
					{ is_deleted: _.neq(true) },
					{ create_time: _.gte(range.start) },
					{ create_time: _.lte(range.end) }
				])
			)
			.field({ platform_no: true, refund_final_amount: true, refund_amount: true })
			.limit(20000)
			.get();
		(logRes.data || []).forEach((row, idx) => {
			const bizNo = safeText(row.platform_no || '', 80) || `rf_${idx}`;
			if (refundSeen.has(bizNo)) return;
			refundSeen.add(bizNo);
			refund_amount += Number(row.refund_final_amount || row.refund_amount || 0);
		});

		return {
			recharge_amount: round2(recharge_amount),
			refund_amount: round2(refund_amount)
		};
	}

	async function computeExchange(dayKey) {
		const range = dayKeyToRangeMs(dayKey);
		if (!range) throw new Error('invalid dayKey');
		const $ = db.command.aggregate;
		const agg = await withdrawCollection
			.aggregate()
			.match(
				_.and([
					{ is_deleted: _.neq(true) },
					{ is_paid: true },
					{ arrival_status: 'received' },
					{ arrival_time: _.gte(range.start) },
					{ arrival_time: _.lte(range.end) }
				])
			)
			.group({
				_id: null,
				totalCount: $.sum(1),
				totalNet: $.sum('$payable')
			})
			.end();
		const row = ((agg && agg.data) || [])[0] || {};
		return {
			exchange_count: Math.max(0, Math.floor(Number(row.totalCount || 0))),
			exchange_net_amount: round2(row.totalNet || 0)
		};
	}

	async function initJobIfNeeded(forceDayKey) {
		let job = await getJob();
		if (job && job.step && job.step !== 'done' && job.dayKey) {
			return job;
		}

		const now = nowTs();
		const yesterday = shDayKeyFromTs(now - 86400000);

		if (forceDayKey) {
			job = {
				mode: 'manual',
				dayKey: String(forceDayKey),
				step: 'flow',
				partial: {},
				force: true
			};
			await setJob(job);
			return job;
		}

		// 每月 1 日优先校正上月（同月只跑一轮；未完成则继续）
		const ymNeed = prevYm(now);
		const monthDone = await redisH5.h5RedisGetJson(MONTH_CORRECT_DONE_KEY);
		const monthAlreadyDone = !!(monthDone && String(monthDone.ym || '') === ymNeed);
		if (isFirstDayOfMonthShanghai(now) && !monthAlreadyDone) {
			const days = listMonthDayKeys(ymNeed);
			const dayKey = days[0];
			if (dayKey) {
				job = {
					mode: 'month_correct',
					dayKey,
					step: 'flow',
					partial: {},
					force: true,
					monthCorrectYm: ymNeed,
					monthCorrectDays: days,
					monthCorrectDayIdx: 0
				};
				await setJob(job);
				return job;
			}
		}

		const missing = await findOldestMissingDay(30);
		if (missing && missing !== yesterday) {
			job = {
				mode: 'backfill',
				dayKey: missing,
				step: 'flow',
				partial: {},
				force: false
			};
			await setJob(job);
			return job;
		}

		const existingYesterday = await getDayDoc(yesterday);
		if (existingYesterday && !forceDayKey) {
			// 昨天已有：只轻量 rebuild
			job = {
				mode: 'daily',
				dayKey: yesterday,
				step: 'rebuild_ranges',
				partial: {},
				force: false,
				alreadyStored: true
			};
			await setJob(job);
			return job;
		}

		job = {
			mode: missing === yesterday ? 'backfill' : 'daily',
			dayKey: yesterday,
			step: 'flow',
			partial: {},
			force: false
		};
		await setJob(job);
		return job;
	}

	async function persistJob(job) {
		if (job && job.mode === 'history') return setHistoryJob(job);
		return setJob(job);
	}

	async function runStep(job) {
		const dayKey = String(job.dayKey || '');
		const step = String(job.step || 'flow');
		const partial = Object.assign({}, job.partial || {});

		if (step === 'flow') {
			Object.assign(partial, await computeFlow(dayKey));
			job.partial = partial;
			job.step = nextStep(step);
			await persistJob(job);
			return { code: 0, message: 'ok', data: { dayKey, step, next: job.step, partialKeys: Object.keys(partial) } };
		}
		if (step === 'trade_type') {
			Object.assign(partial, await computeTradeType(dayKey));
			job.partial = partial;
			job.step = nextStep(step);
			await persistJob(job);
			return { code: 0, message: 'ok', data: { dayKey, step, next: job.step } };
		}
		if (step === 'merchants') {
			Object.assign(partial, await computeMerchants(dayKey));
			job.partial = partial;
			job.step = nextStep(step);
			await persistJob(job);
			return { code: 0, message: 'ok', data: { dayKey, step, next: job.step } };
		}
		if (step === 'recharge_refund') {
			Object.assign(partial, await computeRechargeRefund(dayKey));
			job.partial = partial;
			job.step = nextStep(step);
			await persistJob(job);
			return { code: 0, message: 'ok', data: { dayKey, step, next: job.step } };
		}
		if (step === 'exchange') {
			Object.assign(partial, await computeExchange(dayKey));
			job.partial = partial;
			job.step = nextStep(step);
			await persistJob(job);
			return { code: 0, message: 'ok', data: { dayKey, step, next: job.step } };
		}
		if (step === 'upsert') {
			const source =
				job.mode === 'month_correct'
					? 'month_correct'
					: job.mode === 'history' || job.mode === 'backfill'
						? 'backfill'
						: 'daily';
			const { old, neu } = await upsertDayDoc(dayKey, partial, source);
			await upsertAllTimeDelta(old, neu);
			job.partial = {};
			job.step = nextStep(step);
			job.processedDays = Math.max(0, Number(job.processedDays || 0)) + 1;
			await persistJob(job);
			return { code: 0, message: 'ok', data: { dayKey, step, next: job.step, metrics: neu } };
		}
		if (step === 'rebuild_ranges') {
			// 历史回填过程中不每次刷 Redis 区间（天数多会放大压力）；收尾再刷
			const trends =
				job.mode === 'history' ? null : await rebuildTrendRanges(['week', 'month', '30d']);
			if (job.mode === 'month_correct') {
				const days = Array.isArray(job.monthCorrectDays) ? job.monthCorrectDays : [];
				const nextIdx = Number(job.monthCorrectDayIdx || 0) + 1;
				if (nextIdx < days.length) {
					job.monthCorrectDayIdx = nextIdx;
					job.dayKey = days[nextIdx];
					job.step = 'flow';
					job.partial = {};
					job.force = true;
					await setJob(job);
					return {
						code: 0,
						message: 'ok',
						data: { dayKey, step, nextDay: job.dayKey, next: job.step, trends }
					};
				}
				await recomputeAllTimeFromDays();
				await rebuildTrendRanges(['week', 'month', '30d']);
				await redisH5.h5RedisSetJson(
					MONTH_CORRECT_DONE_KEY,
					{ ym: job.monthCorrectYm, at: nowTs() },
					MONTH_CORRECT_DONE_EX_SEC
				);
				await clearJob();
				return { code: 0, message: 'month_correct_done', data: { ym: job.monthCorrectYm, trends } };
			}
			if (job.mode === 'history') {
				const advanced = await advanceHistoryToNextWorkDay(job);
				if (advanced.done) {
					await recomputeAllTimeFromDays();
					const finalTrends = await rebuildTrendRanges(['week', 'month', '30d']);
					await clearHistoryJob();
					return {
						code: 0,
						message: 'history_done',
						data: {
							lastDay: dayKey,
							fromDay: job.fromDay,
							toDay: job.toDay,
							processedDays: job.processedDays || 0,
							skippedDays: job.skippedDays || 0,
							trends: finalTrends
						}
					};
				}
				await setHistoryJob(advanced.job);
				return {
					code: 0,
					message: 'ok',
					data: {
						dayKey,
						step,
						nextDay: advanced.job.dayKey,
						next: advanced.job.step,
						progress: historyProgress(advanced.job)
					}
				};
			}
			await clearJob();
			return { code: 0, message: 'ok', data: { dayKey, step, trends } };
		}

		if (job.mode === 'history') await clearHistoryJob();
		else await clearJob();
		return { code: 0, message: 'noop', data: { dayKey, step } };
	}

	/**
	 * 从当前 dayKey 的下一天起找下一个需计算的日期；已存在且非 force 则跳过（仅点查 day_key）。
	 */
	async function advanceHistoryToNextWorkDay(job) {
		const toDay = String(job.toDay || '');
		let cursor = shiftDayKey(String(job.dayKey || ''), 1);
		let skipped = 0;
		const force = !!job.force;
		while (cursor && cursor <= toDay && skipped < HISTORY_SKIP_EXISTING_BATCH) {
			if (!force) {
				const exist = await getDayDoc(cursor);
				if (exist) {
					skipped += 1;
					cursor = shiftDayKey(cursor, 1);
					continue;
				}
			}
			const nextJob = Object.assign({}, job, {
				dayKey: cursor,
				step: 'flow',
				partial: {},
				skippedDays: Math.max(0, Number(job.skippedDays || 0)) + skipped
			});
			return { done: false, job: nextJob, skipped };
		}
		if (skipped >= HISTORY_SKIP_EXISTING_BATCH && cursor && cursor <= toDay) {
			// 本 tick 跳过配额用尽：下一 tick 从 cursor 继续跳/算
			const nextJob = Object.assign({}, job, {
				dayKey: cursor,
				step: 'flow',
				partial: {},
				skippedDays: Math.max(0, Number(job.skippedDays || 0)) + skipped,
				pendingSkipProbe: true
			});
			return { done: false, job: nextJob, skipped };
		}
		const nextJob = Object.assign({}, job, {
			skippedDays: Math.max(0, Number(job.skippedDays || 0)) + skipped
		});
		return { done: true, job: nextJob, skipped };
	}

	async function prepareHistoryJobDay(job) {
		job.pendingSkipProbe = false;
		// 非 force 且当前日已落库：本 tick 只跳过（day_key 点查），不跑重查询
		if (!job.force && String(job.step || '') === 'flow') {
			const exist = await getDayDoc(job.dayKey);
			if (exist) {
				job.skippedDays = Math.max(0, Number(job.skippedDays || 0)) + 1;
				const advanced = await advanceHistoryToNextWorkDay(job);
				if (advanced.done) {
					await recomputeAllTimeFromDays();
					const trends = await rebuildTrendRanges(['week', 'month', '30d']);
					await clearHistoryJob();
					return {
						finished: true,
						result: {
							code: 0,
							message: 'history_done',
							data: {
								fromDay: job.fromDay,
								toDay: job.toDay,
								processedDays: job.processedDays || 0,
								skippedDays: advanced.job.skippedDays || 0,
								trends
							}
						}
					};
				}
				await setHistoryJob(advanced.job);
				return {
					finished: false,
					job: advanced.job,
					skippedOnly: true,
					result: {
						code: 0,
						message: 'history_skip',
						data: {
							skippedTo: advanced.job.dayKey,
							progress: historyProgress(advanced.job)
						}
					}
				};
			}
		}
		return { finished: false, job, skippedOnly: false };
	}

	async function startHistoryBackfill(data = {}) {
		const now = nowTs();
		const yesterday = shDayKeyFromTs(now - 86400000);
		let fromDay = String(data.fromDay || data.from || DEFAULT_HISTORY_FROM_DAY).trim() || DEFAULT_HISTORY_FROM_DAY;
		let toDay = String(data.toDay || data.to || yesterday).trim() || yesterday;
		if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDay)) fromDay = DEFAULT_HISTORY_FROM_DAY;
		if (!/^\d{4}-\d{2}-\d{2}$/.test(toDay)) toDay = yesterday;
		if (toDay > yesterday) toDay = yesterday;
		if (fromDay > toDay) {
			return { code: 400, message: `起始日 ${fromDay} 晚于结束日 ${toDay}` };
		}
		const force = !!(data.force === true || data.force === 1 || data.force === '1');
		const job = {
			mode: 'history',
			fromDay,
			toDay,
			dayKey: fromDay,
			step: 'flow',
			partial: {},
			force,
			processedDays: 0,
			skippedDays: 0
		};
		await setHistoryJob(job);
		return {
			code: 0,
			message: 'history_started',
			data: historyProgress(job)
		};
	}

	async function historyBackfillTick() {
		let job = await getHistoryJob();
		if (!job || job.mode !== 'history') {
			return { code: 404, message: '无历史回填任务，请先 op=start' };
		}
		const prepared = await prepareHistoryJobDay(job);
		if (prepared.finished) return prepared.result;
		if (prepared.skippedOnly) return prepared.result;
		job = prepared.job;
		// runStep 内 history 走 setHistoryJob
		const ret = await runStep(job);
		if (ret && ret.data) {
			const latest = await getHistoryJob();
			ret.data.progress = latest ? historyProgress(latest) : null;
		}
		return ret;
	}

	async function historyBackfillStatus() {
		const job = await getHistoryJob();
		if (!job || job.mode !== 'history') {
			return { code: 0, message: 'idle', data: { running: false } };
		}
		const lock = await redisH5.h5RedisGetJson(HISTORY_RUN_LOCK_KEY);
		const lockActive = !!(lock && Number(lock.until || 0) > Date.now());
		return {
			code: 0,
			message: 'running',
			data: {
				running: true,
				autoRunning: lockActive,
				progress: historyProgress(job)
			}
		};
	}

	async function tryAcquireHistoryRunLock(ttlSec = HISTORY_RUN_LOCK_TTL_SEC) {
		const now = Date.now();
		const existing = await redisH5.h5RedisGetJson(HISTORY_RUN_LOCK_KEY);
		if (existing && Number(existing.until || 0) > now) return false;
		await redisH5.h5RedisSetJson(
			HISTORY_RUN_LOCK_KEY,
			{ until: now + ttlSec * 1000, at: now },
			ttlSec
		);
		return true;
	}

	async function releaseHistoryRunLock() {
		await redisH5.h5RedisDel(HISTORY_RUN_LOCK_KEY);
	}

	async function renewHistoryRunLock(ttlSec = HISTORY_RUN_LOCK_TTL_SEC) {
		const now = Date.now();
		await redisH5.h5RedisSetJson(
			HISTORY_RUN_LOCK_KEY,
			{ until: now + ttlSec * 1000, at: now },
			ttlSec
		);
	}

	/**
	 * 在时间预算内连续 tick；接近超时则停，由 runner/定时器接力。
	 */
	async function historyBackfillRunBatch(data = {}) {
		const budgetMs = Math.min(
			HISTORY_BATCH_BUDGET_MS,
			Math.max(20000, Number(data.budgetMs || HISTORY_BATCH_BUDGET_MS) || HISTORY_BATCH_BUDGET_MS)
		);
		const maxSteps = Math.min(
			HISTORY_BATCH_MAX_STEPS,
			Math.max(1, Math.floor(Number(data.maxSteps || HISTORY_BATCH_MAX_STEPS) || HISTORY_BATCH_MAX_STEPS))
		);
		const skipLock = data.skipLock === true;
		if (!skipLock) {
			const ok = await tryAcquireHistoryRunLock();
			if (!ok) {
				const job = await getHistoryJob();
				return {
					code: 0,
					message: 'history_batch_busy',
					data: {
						running: !!(job && job.mode === 'history'),
						progress: job ? historyProgress(job) : null
					}
				};
			}
		}

		const startedAt = Date.now();
		let steps = 0;
		let last = null;
		try {
			for (;;) {
				const job = await getHistoryJob();
				if (!job || job.mode !== 'history') {
					return {
						code: 0,
						message: 'history_done',
						data: { running: false, steps, elapsedMs: Date.now() - startedAt, last }
					};
				}
				if (steps >= maxSteps || Date.now() - startedAt >= budgetMs) break;

				last = await historyBackfillTick();
				steps += 1;
				if (steps % 3 === 0) await renewHistoryRunLock();

				if (last && (last.message === 'history_done' || last.code === 404)) {
					return {
						code: 0,
						message: 'history_done',
						data: {
							running: false,
							steps,
							elapsedMs: Date.now() - startedAt,
							result: last.data || null
						}
					};
				}
				// 重步骤后若剩余预算不足 25s，结束本批交给下一轮
				if (Date.now() - startedAt >= budgetMs - 25000) break;
			}

			const job = await getHistoryJob();
			const still = !!(job && job.mode === 'history');
			return {
				code: 0,
				message: still ? 'history_batch_continue' : 'history_done',
				data: {
					running: still,
					steps,
					elapsedMs: Date.now() - startedAt,
					progress: job ? historyProgress(job) : null,
					lastMessage: last && last.message
				}
			};
		} finally {
			if (!skipLock) await releaseHistoryRunLock();
		}
	}

	/**
	 * 控制台历史回填入口。
	 * op:
	 *  - start：初始化任务；本请求先批跑一段，后续由 history-runner 每分钟自动接力
	 *  - run：对已有任务批跑一段（定时器也会调）
	 *  - tick：仅推进一步（调试用）
	 *  - status：查看进度
	 *  - stop：停止并清除任务
	 */
	async function historyBackfill(data = {}) {
		try {
			const op = String(data.op || data.action || '').trim().toLowerCase();
			if (op === 'status') return await historyBackfillStatus();
			if (op === 'stop' || op === 'reset') {
				await clearHistoryJob();
				await releaseHistoryRunLock();
				return { code: 0, message: 'history_stopped', data: { running: false } };
			}
			if (op === 'tick') {
				return await historyBackfillTick();
			}
			if (op === 'run' || op === 'batch') {
				return await historyBackfillRunBatch(data);
			}
			if (op === 'start' || !op) {
				if (data.reset === true || data.restart === true) {
					await clearHistoryJob();
					await releaseHistoryRunLock();
				}
				const existing = await getHistoryJob();
				if (!(existing && existing.mode === 'history') || data.restart === true) {
					const started = await startHistoryBackfill(data);
					if (started.code !== 0) return started;
				}
				// 本请求先跑一小段；完整回填由 day-stats-hist-runner 每分钟接力
				const batch = await historyBackfillRunBatch(
					Object.assign({}, data, {
						budgetMs: Math.min(50000, Number(data.budgetMs || 50000) || 50000),
						maxSteps: Math.min(8, Number(data.maxSteps || 8) || 8)
					})
				);
				const still = !!(batch && batch.data && batch.data.running);
				return {
					code: 0,
					message: still ? 'history_started_auto' : 'history_done',
					data: {
						running: still,
						progress: (batch && batch.data && batch.data.progress) || null,
						batch,
						hint: still
							? '已启动自动回填：请部署 day-stats-hist-runner（每分钟），无需再手工 tick'
							: '全部完成'
					}
				};
			}
			return { code: 400, message: `未知 op: ${op}` };
		} catch (e) {
			console.error('adminHomeDayStatsHistoryBackfill', e);
			return { code: 500, message: e?.message || '历史回填失败' };
		}
	}

	async function tick(data = {}) {
		try {
			const forceDayKey = data.dayKey ? String(data.dayKey).trim() : '';
			let job = await initJobIfNeeded(forceDayKey || '');
			if (data.reset === true) {
				await clearJob();
				job = await initJobIfNeeded(forceDayKey || '');
			}
			if (job.alreadyStored && job.step === 'rebuild_ranges') {
				const trends = await rebuildTrendRanges(['week', 'month', '30d']);
				await clearJob();
				return { code: 0, message: 'already_stored_rebuild', data: { dayKey: job.dayKey, trends } };
			}
			return await runStep(job);
		} catch (e) {
			console.error('adminHomeDayStatsTick', e);
			return { code: 500, message: e?.message || '日统计分步任务失败' };
		}
	}

	return {
		TRADE_TYPE_DEFS,
		ALLTIME_DAY_KEY,
		DEFAULT_HISTORY_FROM_DAY,
		buildRangeKeys,
		buildTrendFromDayStats,
		rebuildTrendRanges,
		tick,
		historyBackfill,
		listDayKeysEndingYesterday,
		shDayKeyFromTs
	};
}

module.exports = {
	ALLTIME_DAY_KEY,
	DEFAULT_HISTORY_FROM_DAY,
	TRADE_TYPE_DEFS,
	createAdminHomeDayStatsApi,
	listDayKeysEndingYesterday,
	shDayKeyFromTs,
	dayKeyToRangeMs
};
