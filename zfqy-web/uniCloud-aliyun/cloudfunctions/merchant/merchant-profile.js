'use strict';

/**
 * 商户画像：登录日表 + 汇总表刷新 + 列表（只查汇总表，避免慢查询）
 */

const subsidyEngine = require('./subsidy-engine.js');
const deferredUnlock = require('./deferred-unlock.js');

const PAYCHANNEL_LABELS = {
	'06': '贷记卡(06)',
	'31': '白条(31)',
	'05': '借记卡(05)',
	'04': '银联未优惠(04)',
	'02': '微信(02)',
	'01': '支付宝(01)'
};

function addCalendarMonthsYm(ym, delta) {
	const [ys, ms] = String(ym || '').split('-');
	let y = Number(ys);
	let m = Number(ms);
	if (!Number.isFinite(y) || !Number.isFinite(m)) return ym;
	let d = Number(delta) || 0;
	m += d;
	while (m > 12) {
		m -= 12;
		y += 1;
	}
	while (m < 1) {
		m += 12;
		y -= 1;
	}
	return `${y}-${String(m).padStart(2, '0')}`;
}

function createMerchantProfileApi(deps) {
	const {
		db,
		_,
		merchantCollection,
		machineCollection,
		machineTradeCollection,
		withdrawCollection,
		safeText,
		nowTs,
		formatTime,
		floorYuan2,
		normalizePendingBalance,
		resolveMerchantMembershipForAdmin,
		batchComputeReceivedWithdrawAmountForMerchants,
		batchComputeFutureDeferredFrozenForMerchants,
		batchComputeCurrentMonthUnlockForMerchants,
		getBizSettings,
		getMerchantByIdOrUserId
	} = deps;

	const loginDayCol = db.collection('hsy-merchant-login-days');
	const profileCol = db.collection('hsy-merchant-profile-stats');
	const taskCol = db.collection('hsy-points-optimize-tasks');

	const REFRESH_CHUNK = 25;
	const LOGIN_DAY_PAGE = 500;
	/** 画像入表门槛：首次绑定机具满 N 天，且总流水 > 该金额 */
	const PROFILE_MIN_BIND_DAYS = 5;
	const PROFILE_MIN_TRADE_TOTAL = 1000;

	function shanghaiYmd(ts = Date.now()) {
		const t = Number(ts) || Date.now();
		try {
			const parts = new Intl.DateTimeFormat('en-CA', {
				timeZone: 'Asia/Shanghai',
				year: 'numeric',
				month: '2-digit',
				day: '2-digit'
			}).formatToParts(new Date(t));
			const pick = (type) => (parts.find((x) => x.type === type) || {}).value || '';
			return `${pick('year')}-${pick('month')}-${pick('day')}`;
		} catch (e) {
			const d = new Date(t + 8 * 3600000);
			const p = (x) => String(x).padStart(2, '0');
			return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
		}
	}

	function ymdToMs(ymd) {
		const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
		if (!m) return 0;
		const ts = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00+08:00`).getTime();
		return Number.isFinite(ts) ? ts : 0;
	}

	function calendarDaysBetweenYmd(a, b) {
		const x = ymdToMs(a);
		const y = ymdToMs(b);
		if (!(x > 0) || !(y > 0)) return 0;
		return Math.floor((y - x) / 86400000);
	}

	function shiftYmd(ymd, deltaDays) {
		const ts = ymdToMs(ymd);
		if (!(ts > 0)) return '';
		return shanghaiYmd(ts + Number(deltaDays || 0) * 86400000);
	}

	function shiftCalendarMonthsYmd(ymd, deltaMonths) {
		const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
		if (!m) return '';
		let y = Number(m[1]);
		let mo = Number(m[2]);
		const d = Number(m[3]);
		mo += Number(deltaMonths) || 0;
		while (mo > 12) {
			mo -= 12;
			y += 1;
		}
		while (mo < 1) {
			mo += 12;
			y -= 1;
		}
		const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
		const day = Math.min(d, lastDay);
		return `${y}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
	}

	function ratioOf(count, total) {
		const t = Number(total) || 0;
		if (!(t > 0)) return 0;
		return Math.round(((Number(count) || 0) / t) * 10000) / 100;
	}

	function withdrawBucketKey(amount) {
		const n = Number(amount) || 0;
		if (!(n > 0)) return '0';
		if (n <= 100) return '1_100';
		if (n <= 200) return '101_200';
		if (n <= 300) return '201_300';
		if (n <= 400) return '301_400';
		if (n <= 500) return '401_500';
		if (n <= 600) return '501_600';
		if (n <= 800) return '601_800';
		if (n <= 1000) return '801_1000';
		if (n <= 3000) return '1001_3000';
		if (n <= 5000) return '3001_5000';
		if (n <= 10000) return '5001_10000';
		return 'gt_10000';
	}

	/** 展示用两位小数：一律向下截断（禁止 toFixed 四舍五入抬高） */
	function round2(n) {
		return floorYuan2(n);
	}

	function ratePerWan(numer, denom) {
		const d = Number(denom) || 0;
		if (!(d > 0)) return 0;
		return floorYuan2(((Number(numer) || 0) / d) * 10000);
	}

	/** 写入登录自然日（同日只一条）；供 markMerchantLastLogin / 鉴权登录调用 */
	async function recordMerchantLoginDay(merchant, loginTs = Date.now()) {
		if (!merchant || !merchant._id) return false;
		const uid = String(merchant.user_id || merchant._id || '');
		if (!uid) return false;
		const ts = Number(loginTs) || nowTs();
		const ymd = shanghaiYmd(ts);
		try {
			const hit = await loginDayCol
				.where({ merchant_user_id: uid, day_ymd: ymd })
				.limit(1)
				.get();
			const row = (hit.data || [])[0];
			if (row && row._id) {
				await loginDayCol.doc(row._id).update({
					last_login_ts: ts,
					login_count: _.inc(1),
					update_time: ts
				});
				return true;
			}
			await loginDayCol.add({
				merchant_user_id: uid,
				merchant_doc_id: String(merchant._id),
				day_ymd: ymd,
				first_login_ts: ts,
				last_login_ts: ts,
				login_count: 1,
				create_time: ts,
				update_time: ts
			});
			return true;
		} catch (e) {
			const msg = String((e && (e.message || e.errMsg)) || e || '');
			if (/E11000|duplicate key|dup key/i.test(msg)) {
				try {
					const again = await loginDayCol
						.where({ merchant_user_id: uid, day_ymd: ymd })
						.limit(1)
						.get();
					const row = (again.data || [])[0];
					if (row && row._id) {
						await loginDayCol.doc(row._id).update({
							last_login_ts: ts,
							login_count: _.inc(1),
							update_time: ts
						});
					}
				} catch (e2) {}
				return true;
			}
			console.error('recordMerchantLoginDay', uid, e);
			return false;
		}
	}

	async function loadLoginDayYmds(merchantUserId) {
		const uid = String(merchantUserId || '');
		if (!uid) return [];
		const ymds = [];
		let skip = 0;
		for (;;) {
			const r = await loginDayCol
				.where({ merchant_user_id: uid })
				.field({ day_ymd: true })
				.orderBy('day_ymd', 'asc')
				.skip(skip)
				.limit(LOGIN_DAY_PAGE)
				.get();
			const rows = r.data || [];
			for (const row of rows) {
				const y = safeText(row.day_ymd, 16);
				if (y) ymds.push(y);
			}
			if (rows.length < LOGIN_DAY_PAGE) break;
			skip += LOGIN_DAY_PAGE;
			if (skip > 20000) break;
		}
		return ymds;
	}

	function calcAvgLoginIntervalDays(ymds) {
		const list = [...new Set((Array.isArray(ymds) ? ymds : []).map((x) => String(x || '').trim()).filter(Boolean))].sort();
		if (list.length < 2) return null;
		let sum = 0;
		for (let i = 1; i < list.length; i += 1) {
			sum += calendarDaysBetweenYmd(list[i - 1], list[i]);
		}
		return round2(sum / (list.length - 1));
	}

	async function loadLoginDayYmdsMap(uids) {
		const map = new Map();
		const ids = [...new Set((uids || []).map((x) => String(x || '').trim()).filter(Boolean))];
		for (let i = 0; i < ids.length; i += 50) {
			const chunk = ids.slice(i, i + 50);
			let skip = 0;
			for (;;) {
				const r = await loginDayCol
					.where({ merchant_user_id: _.in(chunk) })
					.field({ merchant_user_id: true, day_ymd: true })
					.skip(skip)
					.limit(LOGIN_DAY_PAGE)
					.get();
				const rows = r.data || [];
				for (const row of rows) {
					const uid = String(row.merchant_user_id || '').trim();
					const ymd = safeText(row.day_ymd, 16);
					if (!uid || !ymd) continue;
					if (!map.has(uid)) map.set(uid, []);
					map.get(uid).push(ymd);
				}
				if (rows.length < LOGIN_DAY_PAGE) break;
				skip += LOGIN_DAY_PAGE;
				if (skip > 20000) break;
			}
		}
		for (const [uid, arr] of map.entries()) {
			map.set(uid, [...new Set(arr)].sort());
		}
		return map;
	}

	async function loadDeviceIdsMap(merchantDocs) {
		const map = new Map();
		const firstBindByKey = new Map();
		const keys = [];
		for (const m of merchantDocs || []) {
			const uid = String(m.user_id || m._id || '');
			const id = String(m._id || '');
			if (uid) keys.push(uid);
			if (id && id !== uid) keys.push(id);
		}
		const uniq = [...new Set(keys.filter(Boolean))];
		if (!uniq.length) return { deviceMap: map, firstBindByKey };
		const CHUNK = 200;
		for (let i = 0; i < uniq.length; i += CHUNK) {
			const part = uniq.slice(i, i + CHUNK);
			try {
				const r = await machineCollection
					.where(
						_.and([
							{ is_deleted: _.neq(true) },
							{ is_bound: 1 },
							{ bind_user_id: _.in(part) }
						])
					)
					.field({ device_id: true, bind_user_id: true, bind_time: true })
					.limit(1000)
					.get();
				for (const row of r.data || []) {
					const bid = String(row.bind_user_id || '').trim();
					const did = safeText(row.device_id, 80);
					if (!bid) continue;
					if (did) {
						if (!map.has(bid)) map.set(bid, []);
						const arr = map.get(bid);
						if (!arr.includes(did)) arr.push(did);
					}
					const bt = Number(row.bind_time || 0);
					if (bt > 0) {
						const prev = firstBindByKey.get(bid) || 0;
						if (!prev || bt < prev) firstBindByKey.set(bid, bt);
					}
				}
			} catch (e) {
				console.error('loadDeviceIdsMap', e);
			}
		}
		return { deviceMap: map, firstBindByKey };
	}

	function resolveFirstBindTs(merchant, firstBindByKey) {
		const uid = String((merchant && (merchant.user_id || merchant._id)) || '');
		const docId = String((merchant && merchant._id) || '');
		let minTs = 0;
		const cached = Number(merchant && merchant.points_opt_first_bind_ts) || 0;
		if (cached > 0) minTs = cached;
		const fromMap = (k) => {
			if (!k || !firstBindByKey) return 0;
			return Number(firstBindByKey.get(k) || 0) || 0;
		};
		for (const k of [uid, docId]) {
			const bt = fromMap(k);
			if (bt > 0 && (!minTs || bt < minTs)) minTs = bt;
		}
		const snap = Number(merchant && merchant.bind_time) || 0;
		if (snap > 0 && (!minTs || snap < minTs)) minTs = snap;
		return minTs;
	}

	function meetsProfileGate(firstBindTs, tradeTotal, now = Date.now()) {
		if (!(Number(tradeTotal) > PROFILE_MIN_TRADE_TOTAL)) return false;
		if (!(firstBindTs > 0)) return false;
		const elapsed = calendarDaysBetweenYmd(shanghaiYmd(firstBindTs), shanghaiYmd(now));
		return elapsed >= PROFILE_MIN_BIND_DAYS;
	}

	async function removeProfileDocsByUids(uids) {
		const list = [...new Set((uids || []).map((x) => String(x || '').trim()).filter(Boolean))];
		for (const uid of list) {
			try {
				const hit = await profileCol.where({ merchant_user_id: uid }).limit(5).get();
				for (const row of hit.data || []) {
					if (row && row._id) await profileCol.doc(row._id).remove();
				}
			} catch (e) {
				console.error('removeProfileDocsByUids', uid, e);
			}
		}
	}

	async function sumTradeTotalByUids(uids) {
		const out = new Map();
		const list = [...new Set((uids || []).map((x) => String(x || '').trim()).filter(Boolean))];
		for (const uid of list) out.set(uid, 0);
		if (!list.length) return out;
		const $ = db.command.aggregate;
		try {
			const agg = await machineTradeCollection
				.aggregate()
				.match(
					_.and([
						{ user_id: _.in(list) },
						{ is_deleted: _.neq(true) },
						{ amount: _.gt(0) },
						{ trade_type: _.in(['real', 'virtual']) }
					])
				)
				.group({
					_id: '$user_id',
					total: $.sum('$amount')
				})
				.end();
			for (const row of agg.data || []) {
				const uid = row._id != null ? String(row._id) : '';
				if (!uid) continue;
				out.set(uid, round2(row.total));
			}
			return out;
		} catch (e) {
			console.error('sumTradeTotalByUids aggregate', e);
		}
		// fallback 分页
		const pageSize = 1000;
		for (const uid of list) {
			let skip = 0;
			let sum = 0;
			let guard = 0;
			while (guard < 80) {
				const r = await machineTradeCollection
					.where(
						_.and([
							{ user_id: uid },
							{ is_deleted: _.neq(true) },
							{ amount: _.gt(0) },
							{ trade_type: _.in(['real', 'virtual']) }
						])
					)
					.field({ amount: true })
					.skip(skip)
					.limit(pageSize)
					.get();
				const rows = r.data || [];
				for (const row of rows) sum += Number(row.amount || 0);
				if (rows.length < pageSize) break;
				skip += pageSize;
				guard += 1;
			}
			out.set(uid, round2(sum));
		}
		return out;
	}

	async function upsertProfileDocs(docs) {
		const now = nowTs();
		for (const doc of docs || []) {
			const uid = String(doc.merchant_user_id || '');
			if (!uid) continue;
			const payload = Object.assign({}, doc, { update_time: now });
			try {
				const hit = await profileCol.where({ merchant_user_id: uid }).limit(1).get();
				const row = (hit.data || [])[0];
				if (row && row._id) {
					await profileCol.doc(row._id).update(payload);
				} else {
					payload.create_time = now;
					await profileCol.add(payload);
				}
			} catch (e) {
				console.error('upsertProfileDocs', uid, e);
			}
		}
	}

	async function refreshProfileChunk(merchants, options = {}) {
		const rows = Array.isArray(merchants) ? merchants : [];
		if (!rows.length) return { ok: 0 };
		const now = options.now || nowTs();
		let rechargePackages = null;
		try {
			const biz = typeof getBizSettings === 'function' ? await getBizSettings() : null;
			rechargePackages = (biz && biz.rechargeRules) || null;
		} catch (e) {}

		let profileBiz = null;
		try {
			profileBiz = typeof getBizSettings === 'function' ? await getBizSettings() : null;
		} catch (e) {}
		for (const m of rows) {
			try {
				await deferredUnlock.syncMerchantDeferredUnlock(db, m, now, {
					claimValidDays: profileBiz && profileBiz.incomePacketClaimValidDays,
					optimizeConfig: profileBiz && profileBiz.optimizeConfig
				});
			} catch (e) {
				console.error('refreshProfileChunk deferred unlock', e);
			}
		}

		const [withdrawnByUid, frozenByUid, unlockByUid, deviceMeta] = await Promise.all([
			batchComputeReceivedWithdrawAmountForMerchants(rows),
			batchComputeFutureDeferredFrozenForMerchants(rows, now),
			batchComputeCurrentMonthUnlockForMerchants(rows, now),
			loadDeviceIdsMap(rows)
		]);
		const deviceMap = (deviceMeta && deviceMeta.deviceMap) || new Map();
		const firstBindByKey = (deviceMeta && deviceMeta.firstBindByKey) || new Map();
		const uidKeys = [];
		for (const m of rows) {
			const uid = String(m.user_id || m._id || '');
			const docId = String(m._id || '');
			if (uid) uidKeys.push(uid);
			if (docId && docId !== uid) uidKeys.push(docId);
		}
		const tradeByUid = await sumTradeTotalByUids(uidKeys);

		const docs = [];
		const skipUids = [];
		for (const m of rows) {
			const uid = String(m.user_id || m._id || '');
			const docId = String(m._id || '');
			if (!uid) continue;
			const tradeTotal = round2(
				(tradeByUid.get(uid) || 0) + (docId && docId !== uid ? tradeByUid.get(docId) || 0 : 0)
			);
			const firstBindTs = resolveFirstBindTs(m, firstBindByKey);
			if (!meetsProfileGate(firstBindTs, tradeTotal, now)) {
				skipUids.push(uid);
				continue;
			}
			const devices = [
				...(deviceMap.get(uid) || []),
				...(deviceMap.get(docId) || [])
			];
			const snap = safeText(m.device_id, 80);
			if (snap && !devices.includes(snap)) devices.push(snap);
			const deviceIds = [...new Set(devices.filter(Boolean))].join('、');

			const membership = resolveMerchantMembershipForAdmin
				? resolveMerchantMembershipForAdmin(m, rechargePackages)
				: { level: '普通会员' };
			const withdrawn = round2(withdrawnByUid.get(uid) || 0);
			const pending = round2(
				typeof normalizePendingBalance === 'function'
					? normalizePendingBalance(m)
					: Number(m.account_points || m.withdraw_pending_balance || 0)
			);
			const frozen = round2(
				frozenByUid.has(uid) ? frozenByUid.get(uid) : Number(m.frozen_amount || 0)
			);
			const monthUnlock = round2(unlockByUid.get(uid) || 0);
			const deferredUnlockAmt = round2(m.deferred_unlock_amount || 0);
			const rateCurrent = ratePerWan(withdrawn, tradeTotal);
			const rateExpected = ratePerWan(withdrawn + pending + frozen + monthUnlock, tradeTotal);

			const ymds = await loadLoginDayYmds(uid);
			const avgInterval = calcAvgLoginIntervalDays(ymds);

			docs.push({
				merchant_doc_id: docId,
				merchant_user_id: uid,
				wx_avatar: safeText(m.wx_avatar, 500),
				wx_nickname: safeText(m.wx_nickname || m.mobile || '', 80) || '-',
				device_ids: deviceIds,
				membership_level: safeText(membership.level || '普通会员', 40) || '普通会员',
				withdrawn_amount: withdrawn,
				pending_amount: pending,
				frozen_amount: frozen,
				month_unlock_amount: monthUnlock,
				deferred_unlock_amount: deferredUnlockAmt,
				trade_total: tradeTotal,
				rate_current: rateCurrent,
				rate_expected: rateExpected,
				login_time: Number(m.login_time || 0) || 0,
				login_avg_interval_days: avgInterval == null ? null : avgInterval,
				first_bind_ts: firstBindTs
			});
		}
		if (skipUids.length) await removeProfileDocsByUids(skipUids);
		await upsertProfileDocs(docs);
		return { ok: docs.length, skipped: skipUids.length };
	}

	async function merchantProfileRefreshRun(data = {}) {
		let batchId = safeText(data.batchId || data.taskId, 80);
		let task = null;
		if (batchId) {
			const tr = await taskCol.where({ batch_id: batchId }).limit(1).get();
			task = (tr.data || [])[0] || null;
		}
		const now = nowTs();
		if (!task) {
			batchId = `mpr_${shanghaiYmd(now)}_${Math.random().toString(36).slice(2, 8)}`;
			const add = await taskCol.add({
				batch_id: batchId,
				kind: 'merchant_profile',
				status: 'running',
				cursor: '',
				scanned: 0,
				upgraded: 0,
				failed: 0,
				create_time: now,
				update_time: now
			});
			task = { _id: add.id, batch_id: batchId, cursor: '', scanned: 0, upgraded: 0, failed: 0 };
		}

		const chunk = Math.min(40, Math.max(5, Number(data.chunkSize) || REFRESH_CHUNK));
		const cursor = safeText(data.cursor != null ? data.cursor : task.cursor, 80);
		const where = cursor ? { _id: _.gt(cursor) } : {};
		const res = await merchantCollection
			.where(where)
			.field({
				_id: true,
				user_id: true,
				wx_avatar: true,
				wx_nickname: true,
				mobile: true,
				device_id: true,
				bind_time: true,
				points_opt_first_bind_ts: true,
				login_time: true,
				account_points: true,
				withdraw_pending_balance: true,
				frozen_amount: true,
				deferred_unlock_amount: true,
				deferred_unlock_accrued_ym: true,
				upgrade_points_cleared_at: true,
				membership_name: true,
				member_tier: true,
				membership_tier: true,
				h5_member_tier: true,
				recharge_package_reward: true,
				estimated_free_quota: true,
				recharge_package_quota: true,
				recharge_update_time: true,
				recharge_cycle_start: true,
				silver_member_start_at: true,
				silver_member_end_at: true,
				available_reward: true,
				withdraw_quota_balance: true
			})
			.orderBy('_id', 'asc')
			.limit(chunk)
			.get();
		const rows = res.data || [];
		let scanned = Number(task.scanned || 0);
		let upgraded = Number(task.upgraded || 0);
		let failed = Number(task.failed || 0);

		try {
			const r = await refreshProfileChunk(rows, { now });
			scanned += rows.length;
			upgraded += Number(r.ok || 0);
		} catch (e) {
			failed += rows.length;
			console.error('merchantProfileRefreshRun chunk', e);
		}

		const nextCursor = rows.length ? String(rows[rows.length - 1]._id) : cursor;
		const done = rows.length < chunk;
		await taskCol.doc(task._id).update({
			cursor: nextCursor,
			scanned,
			upgraded,
			failed,
			status: done ? 'done' : 'running',
			update_time: nowTs()
		});

		return {
			code: 0,
			message: done ? '本轮完成' : '继续调用以续跑',
			data: {
				batchId,
				done,
				nextCursor: done ? '' : nextCursor,
				scanned,
				upgraded,
				failed
			}
		};
	}

	const SORT_FIELDS = {
		withdrawn: 'withdrawn_amount',
		withdrawn_amount: 'withdrawn_amount',
		pending: 'pending_amount',
		pending_amount: 'pending_amount',
		tradeTotal: 'trade_total',
		trade_total: 'trade_total',
		rateCurrent: 'rate_current',
		rate_current: 'rate_current',
		rateExpected: 'rate_expected',
		rate_expected: 'rate_expected'
	};

	async function resolveUserIdsByDeviceKeyword(keyword) {
		const val = safeText(keyword, 80);
		if (!val) return [];
		try {
			const r = await machineCollection
				.where(
					_.and([
						{ device_id: val },
						{ is_deleted: _.neq(true) },
						{ is_bound: 1 },
						{ bind_user_id: _.neq('') }
					])
				)
				.field({ bind_user_id: true })
				.limit(20)
				.get();
			return [
				...new Set((r.data || []).map((x) => String(x.bind_user_id || '').trim()).filter(Boolean))
			];
		} catch (e) {
			console.error('resolveUserIdsByDeviceKeyword', e);
			return [];
		}
	}

	async function loadAllProfileStatRows() {
		const pageSize = 500;
		const rows = [];
		let lastId = '';
		for (;;) {
			let query = profileCol;
			if (lastId) query = query.where({ _id: _.gt(lastId) });
			const res = await query
				.field({
					_id: true,
					merchant_user_id: true,
					merchant_doc_id: true,
					membership_level: true,
					withdrawn_amount: true,
					login_time: true
				})
				.orderBy('_id', 'asc')
				.limit(pageSize)
				.get();
			const batch = res.data || [];
			if (!batch.length) break;
			for (const row of batch) rows.push(row);
			lastId = String(batch[batch.length - 1]._id || '');
			if (!lastId || batch.length < pageSize) break;
		}
		return rows;
	}

	async function loadLiveLoginTimeMap(uids) {
		const map = new Map();
		const ids = [...new Set((uids || []).map((x) => String(x || '').trim()).filter(Boolean))];
		for (let i = 0; i < ids.length; i += 100) {
			const chunk = ids.slice(i, i + 100);
			const res = await merchantCollection
				.where(_.or([{ user_id: _.in(chunk) }, { _id: _.in(chunk) }]))
				.field({ _id: true, user_id: true, login_time: true })
				.limit(200)
				.get();
			for (const m of res.data || []) {
				const ts = Number(m.login_time || 0) || 0;
				if (m.user_id) map.set(String(m.user_id), ts);
				if (m._id) map.set(String(m._id), ts);
			}
		}
		return map;
	}

	async function merchantProfileOverview() {
		try {
		const now = nowTs();
		const todayYmd = shanghaiYmd(now);
		const rows = await loadAllProfileStatRows();
		const loginMap = await loadLiveLoginTimeMap(
			rows.map((r) => r.merchant_user_id || r.merchant_doc_id)
		);

		const loginBuckets = {
			daily: 0,
			d2_3: 0,
			d4_7: 0,
			d7plus: 0,
			monthPlus: 0
		};
		const withdrawBuckets = {
			gt_10000: 0,
			'5001_10000': 0,
			'3001_5000': 0,
			'1001_3000': 0,
			'801_1000': 0,
			'601_800': 0,
			'501_600': 0,
			'401_500': 0,
			'301_400': 0,
			'201_300': 0,
			'101_200': 0,
			'1_100': 0,
			'0': 0
		};
		let memberWithdrawTotal = 0;

		for (const row of rows) {
			const uid = String(row.merchant_user_id || row.merchant_doc_id || '');
			const liveLogin = loginMap.has(uid) ? loginMap.get(uid) : Number(row.login_time || 0) || 0;
			const loginTs = Number(liveLogin || 0) || 0;
			if (!(loginTs > 0)) {
				loginBuckets.monthPlus += 1;
			} else {
				const loginYmd = shanghaiYmd(loginTs);
				const idleDays = Math.max(0, calendarDaysBetweenYmd(loginYmd, todayYmd));
				if (idleDays <= 1) loginBuckets.daily += 1;
				else if (idleDays <= 3) loginBuckets.d2_3 += 1;
				else if (idleDays <= 7) loginBuckets.d4_7 += 1;
				else if (idleDays <= 30) loginBuckets.d7plus += 1;
				else loginBuckets.monthPlus += 1;
			}

			const level = String(row.membership_level || '普通会员').trim() || '普通会员';
			if (level === '普通会员') continue;
			memberWithdrawTotal += 1;
			const key = withdrawBucketKey(row.withdrawn_amount);
			withdrawBuckets[key] = (withdrawBuckets[key] || 0) + 1;
		}

		const loginTotal = rows.length;
		const loginItems = [
			{
				key: 'daily',
				label: '每天登录',
				hint: `${shiftYmd(todayYmd, -1)}、${todayYmd} 登录过`,
				count: loginBuckets.daily
			},
			{
				key: 'd2_3',
				label: '2～3 天未登录',
				hint: `${shiftYmd(todayYmd, -3)}、${shiftYmd(todayYmd, -2)} 登录过`,
				count: loginBuckets.d2_3
			},
			{
				key: 'd4_7',
				label: '4～7 天未登录',
				hint: `${shiftYmd(todayYmd, -7)}、${shiftYmd(todayYmd, -6)}、${shiftYmd(todayYmd, -5)}、${shiftYmd(todayYmd, -4)} 登录过`,
				count: loginBuckets.d4_7
			},
			{
				key: 'd7plus',
				label: '7～30 天未登录',
				hint: `${shiftYmd(todayYmd, -30)}～${shiftYmd(todayYmd, -8)} 登录过`,
				count: loginBuckets.d7plus
			},
			{
				key: 'monthPlus',
				label: '1 个月以上未登录',
				hint: `${shiftYmd(todayYmd, -31)} 及更早登录过，或无登录记录`,
				count: loginBuckets.monthPlus
			}
		].map((item) =>
			Object.assign({}, item, {
				ratio: ratioOf(item.count, loginTotal),
				total: loginTotal
			})
		);

		const withdrawDefs = [
			{ key: 'gt_10000', label: '提现超过 1 万' },
			{ key: '5001_10000', label: '提现 5001～10000' },
			{ key: '3001_5000', label: '提现 3001～5000' },
			{ key: '1001_3000', label: '提现 1001～3000' },
			{ key: '801_1000', label: '提现 801～1000' },
			{ key: '601_800', label: '提现 601～800' },
			{ key: '501_600', label: '提现 501～600' },
			{ key: '401_500', label: '提现 401～500' },
			{ key: '301_400', label: '提现 301～400' },
			{ key: '201_300', label: '提现 201～300' },
			{ key: '101_200', label: '提现 101～200' },
			{ key: '1_100', label: '提现 1～100' },
			{ key: '0', label: '提现 0' }
		];
		const withdrawItems = withdrawDefs.map((item) => {
			const count = withdrawBuckets[item.key] || 0;
			return {
				key: item.key,
				label: item.label,
				count,
				ratio: ratioOf(count, memberWithdrawTotal),
				total: memberWithdrawTotal
			};
		});

		return {
			code: 0,
			message: 'ok',
			data: {
				todayYmd,
				loginTotal,
				memberWithdrawTotal,
				loginItems,
				withdrawItems
			}
		};
		} catch (e) {
			console.error('merchantProfileOverview', e);
			return { code: 500, message: '画像总览统计失败' };
		}
	}

	async function merchantProfileList(data = {}) {
		const page = Math.max(1, Number(data.page) || 1);
		const pageSize = Math.min(100, Math.max(1, Number(data.pageSize) || 20));
		const sortKey = SORT_FIELDS[String(data.sortField || data.orderBy || '').trim()] || '';
		const sortOrder = String(data.sortOrder || data.order || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';

		const nameKw = safeText(data.wxNickname || data.name || data.nickname, 60);
		const deviceKw = safeText(data.deviceId || data.device_ids || data.keywordDevice, 80);

		const whereParts = [];
		if (deviceKw) {
			const uids = await resolveUserIdsByDeviceKeyword(deviceKw);
			if (uids.length) {
				whereParts.push(
					_.or([
						{ merchant_user_id: _.in(uids) },
						{ device_ids: new RegExp(deviceKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }
					])
				);
			} else {
				whereParts.push({
					device_ids: new RegExp(deviceKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
				});
			}
		}
		if (nameKw) {
			whereParts.push({
				wx_nickname: new RegExp(nameKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
			});
		}
		const where = whereParts.length === 0 ? {} : whereParts.length === 1 ? whereParts[0] : _.and(whereParts);

		let total = 0;
		try {
			const cr = await profileCol.where(where).count();
			total = Number(cr.total || 0);
		} catch (e) {
			total = 0;
		}

		let query = profileCol.where(where);
		if (sortKey) {
			query = query.orderBy(sortKey, sortOrder);
		} else {
			query = query.orderBy('update_time', 'desc');
		}
		const listRes = await query
			.skip((page - 1) * pageSize)
			.limit(pageSize)
			.get();

		let loginDayMap = new Map();
		let loginDaysLoaded = false;
		try {
			loginDayMap = await loadLoginDayYmdsMap(
				(listRes.data || []).map((row) => row.merchant_user_id || row.merchant_doc_id)
			);
			loginDaysLoaded = true;
		} catch (e) {
			console.error('merchantProfileList login days', e);
		}

		const list = (listRes.data || []).map((row) => {
			const uid = String(row.merchant_user_id || row.merchant_doc_id || '');
			const avg = loginDaysLoaded
				? calcAvgLoginIntervalDays(loginDayMap.get(uid) || [])
				: row.login_avg_interval_days;
			return {
				id: row.merchant_doc_id || row._id,
				userId: row.merchant_user_id,
				avatar: row.wx_avatar || '',
				name: row.wx_nickname || '-',
				deviceIds: row.device_ids || '',
				membershipLevel: row.membership_level || '普通会员',
				withdrawn: round2(row.withdrawn_amount),
				pendingWithdraw: round2(row.pending_amount),
				frozenAmount: round2(row.frozen_amount),
				monthUnlockAmount: round2(row.month_unlock_amount),
				deferredUnlockAmount: round2(row.deferred_unlock_amount),
				tradeTotal: round2(row.trade_total),
				rateCurrent: round2(row.rate_current),
				rateExpected: round2(row.rate_expected),
				loginTime: row.login_time ? formatTime(row.login_time) : '-',
				loginTimeTs: Number(row.login_time || 0) || 0,
				loginAvgIntervalDays: avg == null || avg === '' ? null : round2(avg),
				updateTime: row.update_time ? formatTime(row.update_time) : '-'
			};
		});

		return {
			code: 0,
			message: 'ok',
			data: {
				list,
				total,
				page,
				pageSize,
				sortField: sortKey || '',
				sortOrder: sortKey ? sortOrder : ''
			}
		};
	}

	function listLastNDays(n, now = Date.now()) {
		const out = [];
		const today = shanghaiYmd(now);
		const startMs = ymdToMs(today) - (Math.max(1, n) - 1) * 86400000;
		for (let i = 0; i < n; i += 1) {
			out.push(shanghaiYmd(startMs + i * 86400000));
		}
		return out;
	}

	function listLastNMonths(n, now = Date.now()) {
		const cur = shanghaiYmd(now).slice(0, 7);
		const out = [];
		for (let i = n - 1; i >= 0; i -= 1) {
			out.push(addCalendarMonthsYm(cur, -i));
		}
		return out;
	}

	function medianOf(nums) {
		const arr = (nums || []).map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
		if (!arr.length) return 0;
		const mid = Math.floor(arr.length / 2);
		if (arr.length % 2) return round2(arr[mid]);
		return round2((arr[mid - 1] + arr[mid]) / 2);
	}

	/**
	 * 流失：目标月已结束时，应解锁分片未释放部分（与月积分洞察 lostPoints 同口径）
	 */
	async function calcLostPointsByMonth(uid, monthList, now, optimizeConfig) {
		const lostByYm = {};
		for (const ym of monthList) lostByYm[ym] = 0;
		if (!uid) return lostByYm;
		const curYm = subsidyEngine.monthNoFromTs(now);
		let trades = [];
		try {
			const tRes = await machineTradeCollection
				.where(subsidyEngine.buildEligibleSubsidyTradeWhere(db, uid))
				.field({
					amount: true,
					cashback: true,
					release_amount: true,
					release_ratio: true,
					create_time: true
				})
				.orderBy('create_time', 'asc')
				.limit(20000)
				.get();
			trades = tRes.data || [];
		} catch (e) {
			console.error('calcLostPointsByMonth trades', e);
			return lostByYm;
		}
		const flowByYm = {};
		for (const t of trades) {
			const amount = Number(t.amount || 0);
			if (!(amount > 0)) continue;
			const tradeYm = subsidyEngine.monthNoFromTs(Number(t.create_time || now));
			flowByYm[tradeYm] = floorYuan2((flowByYm[tradeYm] || 0) + amount);
		}
		const sourceSlicesByYm = subsidyEngine.buildDeferredSlicesByMonth(
			trades,
			now,
			10000,
			optimizeConfig
		);
		const dueSlicesByTargetSource = {};
		Object.keys(sourceSlicesByYm).forEach((srcYm) => {
			const slices = sourceSlicesByYm[srcYm] || [];
			for (let k = 1; k <= 4; k += 1) {
				const targetYm = addCalendarMonthsYm(srcYm, k);
				if (!dueSlicesByTargetSource[targetYm]) dueSlicesByTargetSource[targetYm] = {};
				dueSlicesByTargetSource[targetYm][srcYm] = slices.slice();
			}
		});
		const releasedPointsByTargetSource = {};
		Object.keys(flowByYm)
			.sort((a, b) => String(a).localeCompare(String(b)))
			.forEach((targetYm) => {
				const tiers = Math.floor(Number(flowByYm[targetYm] || 0) / 10000);
				if (tiers <= 0) return;
				const srcMap = dueSlicesByTargetSource[targetYm] || {};
				const srcMonths = Object.keys(srcMap).sort((a, b) => String(a).localeCompare(String(b)));
				for (const srcYm of srcMonths) {
					const slices = Array.isArray(srcMap[srcYm]) ? srcMap[srcYm] : [];
					const canGrant = Math.min(slices.length, tiers);
					if (canGrant <= 0) continue;
					if (!releasedPointsByTargetSource[targetYm]) releasedPointsByTargetSource[targetYm] = {};
					let pts = 0;
					for (let i = 0; i < canGrant; i += 1) pts += Number(slices[i] || 0);
					releasedPointsByTargetSource[targetYm][srcYm] = floorYuan2((releasedPointsByTargetSource[targetYm][srcYm] || 0) + pts);
				}
			});
		for (const ym of monthList) {
			const monthEnded = String(ym).localeCompare(String(curYm)) < 0;
			if (!monthEnded) {
				lostByYm[ym] = 0;
				continue;
			}
			const dueMap = dueSlicesByTargetSource[ym] || {};
			const relPtsMap = releasedPointsByTargetSource[ym] || {};
			let duePoints = 0;
			let releasedPoints = 0;
			Object.keys(dueMap).forEach((srcYm) => {
				const slices = Array.isArray(dueMap[srcYm]) ? dueMap[srcYm] : [];
				duePoints += slices.reduce((s, x) => s + Number(x || 0), 0);
				releasedPoints += Number(relPtsMap[srcYm] || 0);
			});
			lostByYm[ym] = round2(Math.max(0, duePoints - releasedPoints));
		}
		return lostByYm;
	}

	async function merchantProfileDetail(data = {}) {
		const key = safeText(
			data.merchantUserId || data.userId || data.merchantId || data.merchantDocId,
			80
		);
		if (!key) return { code: 400, message: '请指定商户' };
		if (typeof getMerchantByIdOrUserId !== 'function') {
			return { code: 500, message: '商户查询未就绪' };
		}
		const merchant = await getMerchantByIdOrUserId(key);
		if (!merchant) return { code: 404, message: '商户不存在' };
		const uid = String(merchant.user_id || merchant._id || '');
		const now = nowTs();
		const days30 = listLastNDays(30, now);
		const dayStartMs = ymdToMs(days30[0]);
		const months6 = listLastNMonths(6, now);

		let biz = {};
		try {
			biz = (typeof getBizSettings === 'function' && (await getBizSettings())) || {};
		} catch (e) {}
		const optimizeConfig = biz.optimizeConfig;

		// 近 30 日流水 + 全量金额样本（均笔/中位数）+ 渠道构成
		const dailyFlowMap = {};
		for (const d of days30) dailyFlowMap[d] = 0;
		const channelMap = {};
		const tradeAmounts = [];
		let tradeSum = 0;
		let tradeCnt = 0;
		try {
			let skip = 0;
			const pageSize = 1000;
			for (let guard = 0; guard < 40; guard += 1) {
				const r = await machineTradeCollection
					.where(
						_.and([
							{ user_id: uid },
							{ is_deleted: _.neq(true) },
							{ amount: _.gt(0) },
							{ trade_type: _.in(['real', 'virtual']) }
						])
					)
					.field({ amount: true, create_time: true, paychannel: true })
					.orderBy('create_time', 'asc')
					.skip(skip)
					.limit(pageSize)
					.get();
				const rows = r.data || [];
				for (const row of rows) {
					const amt = Number(row.amount || 0);
					if (!(amt > 0)) continue;
					tradeAmounts.push(amt);
					tradeSum += amt;
					tradeCnt += 1;
					const ch = String(row.paychannel || '').trim() || 'other';
					channelMap[ch] = round2((channelMap[ch] || 0) + amt);
					const ts = Number(row.create_time || 0);
					if (ts >= dayStartMs) {
						const ymd = shanghaiYmd(ts);
						if (Object.prototype.hasOwnProperty.call(dailyFlowMap, ymd)) {
							dailyFlowMap[ymd] = round2(dailyFlowMap[ymd] + amt);
						}
					}
				}
				if (rows.length < pageSize) break;
				skip += pageSize;
			}
		} catch (e) {
			console.error('merchantProfileDetail trades', e);
		}

		const channelPie = Object.keys(channelMap)
			.sort((a, b) => channelMap[b] - channelMap[a])
			.map((k) => ({
				key: k,
				name: PAYCHANNEL_LABELS[k] || (k === 'other' ? '其他(虚拟的)' : k),
				value: round2(channelMap[k])
			}));

		// 近 6 月提现（已到账）
		const withdrawByYm = {};
		for (const ym of months6) withdrawByYm[ym] = 0;
		const withdrawAmounts = [];
		try {
			let skip = 0;
			const pageSize = 500;
			for (let guard = 0; guard < 40; guard += 1) {
				const r = await withdrawCollection
					.where(
						_.and([
							{ is_deleted: _.neq(true) },
							{ merchant_user_id: uid },
							{ arrival_status: 'received' }
						])
					)
					.field({ amount: true, create_time: true, paid_time: true, arrival_time: true })
					.orderBy('create_time', 'asc')
					.skip(skip)
					.limit(pageSize)
					.get();
				const rows = r.data || [];
				for (const row of rows) {
					const amt = Number(row.amount || 0);
					if (!(amt > 0)) continue;
					withdrawAmounts.push(amt);
					const ts = Number(row.arrival_time || row.paid_time || row.create_time || 0);
					if (!ts) continue;
					const ym = shanghaiYmd(ts).slice(0, 7);
					if (Object.prototype.hasOwnProperty.call(withdrawByYm, ym)) {
						withdrawByYm[ym] = round2(withdrawByYm[ym] + amt);
					}
				}
				if (rows.length < pageSize) break;
				skip += pageSize;
			}
		} catch (e) {
			console.error('merchantProfileDetail withdraw', e);
		}

		const lostByYm = await calcLostPointsByMonth(uid, months6, now, optimizeConfig);

		// 近 30 日登录次数
		const loginByDay = {};
		for (const d of days30) loginByDay[d] = 0;
		try {
			const lr = await loginDayCol
				.where(
					_.and([{ merchant_user_id: uid }, { day_ymd: _.gte(days30[0]) }, { day_ymd: _.lte(days30[days30.length - 1]) }])
				)
				.field({ day_ymd: true, login_count: true })
				.limit(40)
				.get();
			for (const row of lr.data || []) {
				const ymd = safeText(row.day_ymd, 16);
				if (!Object.prototype.hasOwnProperty.call(loginByDay, ymd)) continue;
				const c = Number(row.login_count);
				loginByDay[ymd] = Number.isFinite(c) && c > 0 ? Math.floor(c) : 1;
			}
		} catch (e) {
			console.error('merchantProfileDetail login days', e);
		}

		const avgWithdraw =
			withdrawAmounts.length > 0
				? round2(withdrawAmounts.reduce((s, x) => s + x, 0) / withdrawAmounts.length)
				: 0;
		const avgTrade = tradeCnt > 0 ? round2(tradeSum / tradeCnt) : 0;
		const medianTrade = medianOf(tradeAmounts);

		let profileSnap = null;
		try {
			const pr = await profileCol.where({ merchant_user_id: uid }).limit(1).get();
			profileSnap = (pr.data || [])[0] || null;
		} catch (e) {}

		const membership = resolveMerchantMembershipForAdmin
			? resolveMerchantMembershipForAdmin(merchant, (biz && biz.rechargeRules) || null)
			: { level: '普通会员' };

		return {
			code: 0,
			message: 'ok',
			data: {
				merchant: {
					id: merchant._id,
					userId: uid,
					name: safeText(merchant.wx_nickname || merchant.mobile || '', 80) || '-',
					avatar: safeText(merchant.wx_avatar, 500),
					membershipLevel: (membership && membership.level) || '普通会员',
					deviceIds: (profileSnap && profileSnap.device_ids) || safeText(merchant.device_id, 80)
				},
				dailyFlow: {
					categories: days30,
					values: days30.map((d) => round2(dailyFlowMap[d] || 0))
				},
				channelPie,
				stats: {
					avgWithdrawAmount: avgWithdraw,
					avgTradeAmount: avgTrade,
					medianTradeAmount: medianTrade,
					tradeCount: tradeCnt,
					withdrawCount: withdrawAmounts.length
				},
				monthly: {
					categories: months6,
					withdrawValues: months6.map((ym) => round2(withdrawByYm[ym] || 0)),
					lostPointsValues: months6.map((ym) => round2(lostByYm[ym] || 0))
				},
				dailyLogin: {
					categories: days30,
					values: days30.map((d) => Number(loginByDay[d] || 0))
				}
			}
		};
	}

	return {
		recordMerchantLoginDay,
		merchantProfileList,
		merchantProfileOverview,
		merchantProfileDetail,
		merchantProfileRefreshRun,
		refreshProfileChunk
	};
}

module.exports = {
	createMerchantProfileApi
};
