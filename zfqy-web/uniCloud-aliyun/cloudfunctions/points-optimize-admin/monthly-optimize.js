'use strict';

/**
 * 月积分优化：满绑定天数首砍 + 每月打乱分批 + 每月一次 + 最小间隔。
 * 砍：待提现（account_points / withdraw_pending_balance）、未领分片、frozen_amount。
 */

const deferredUnlock = require('./deferred-unlock.js');

function createMonthlyOptimizeApi(ctx) {
	const {
		db,
		_,
		merchantCollection,
		floor2,
		effectiveOf,
		safeText,
		nowTs,
		addLog,
		loadSlicesForMerchant,
		isAutoOptimizableSlice,
		applySliceDiffsToDb,
		syncPendingPacketsForSlices,
		getBizSettings,
		getOperator,
		formatTime,
		invalidateH5MerchantCaches,
		getMerchantByIdOrUserId,
		mapPool,
		DB_WRITE_CONCURRENCY
	} = ctx;

	const machineCol = db.collection('hsy-machine');
	const taskCol = db.collection('hsy-points-optimize-tasks');

	const DEFAULT_RATE = 10;
	const DEFAULT_INTERVAL = 10;
	const DEFAULT_BIND_DAYS = 30;
	/** 最近一次登录距今满 N 天（含边界）才月度砍；无 login_time 视为可砍 */
	const DEFAULT_IDLE_DAYS = 7;
	const BATCH_PAGE = 20;

	function shanghaiParts(ts = Date.now()) {
		const t = Number(ts) || Date.now();
		try {
			const parts = new Intl.DateTimeFormat('en-CA', {
				timeZone: 'Asia/Shanghai',
				year: 'numeric',
				month: '2-digit',
				day: '2-digit'
			}).formatToParts(new Date(t));
			const pick = (type) => (parts.find((x) => x.type === type) || {}).value || '';
			const year = Number(pick('year'));
			const month = Number(pick('month'));
			const day = Number(pick('day'));
			const ymd = `${pick('year')}-${pick('month')}-${pick('day')}`;
			const ym = `${pick('year')}-${pick('month')}`;
			return { year, month, day, ymd, ym, ts: t };
		} catch (e) {
			const d = new Date(t + 8 * 3600000);
			const year = d.getUTCFullYear();
			const month = d.getUTCMonth() + 1;
			const day = d.getUTCDate();
			const p = (x) => String(x).padStart(2, '0');
			return {
				year,
				month,
				day,
				ymd: `${year}-${p(month)}-${p(day)}`,
				ym: `${year}-${p(month)}`,
				ts: t
			};
		}
	}

	function daysInMonth(year, month) {
		return new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
	}

	function ymdToShanghaiStartMs(ymd) {
		const s = String(ymd || '').trim();
		const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
		if (!m) return 0;
		const ts = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00+08:00`).getTime();
		return Number.isFinite(ts) ? ts : 0;
	}

	/** 两自然日间隔（含同日=0）；1/31→2/10 = 10 */
	function calendarDaysBetweenYmd(fromYmd, toYmd) {
		const a = ymdToShanghaiStartMs(fromYmd);
		const b = ymdToShanghaiStartMs(toYmd);
		if (!(a > 0) || !(b > 0)) return 0;
		return Math.floor((b - a) / 86400000);
	}

	function hashU32(str) {
		let h = 2166136261;
		const s = String(str || '');
		for (let i = 0; i < s.length; i += 1) {
			h ^= s.charCodeAt(i);
			h = Math.imul(h, 16777619);
		}
		return h >>> 0;
	}

	/** 当月打乱：商户落到 1..daysInMonth 的某一天；每月种子不同 */
	function assignedDayOfMonth(merchantUserId, ym, days) {
		const d = Math.max(1, Number(days) || 30);
		const h = hashU32(`${merchantUserId}|${ym}|po-month-v1`);
		return (h % d) + 1;
	}

	function normalizeMonthlyConfig(biz = {}) {
		const enabled =
			biz.pointsOptimizeMonthlyEnabled === true ||
			biz.pointsOptimizeMonthlyEnabled === '1' ||
			biz.pointsOptimizeMonthlyEnabled === 1;
		let rate = Number(biz.pointsOptimizeMonthlyRatePercent);
		if (!Number.isFinite(rate) || rate < 0 || rate > 100) rate = DEFAULT_RATE;
		rate = Number(rate.toFixed(4));
		let minInterval = Math.floor(Number(biz.pointsOptimizeMonthlyMinIntervalDays));
		if (!Number.isFinite(minInterval) || minInterval < 0) minInterval = DEFAULT_INTERVAL;
		minInterval = Math.min(365, Math.max(0, minInterval));
		let bindDays = Math.floor(Number(biz.pointsOptimizeMonthlyBindDays));
		if (!Number.isFinite(bindDays) || bindDays < 1) bindDays = DEFAULT_BIND_DAYS;
		bindDays = Math.min(3650, Math.max(1, bindDays));
		let idleDays = Math.floor(Number(biz.pointsOptimizeMonthlyIdleDays));
		if (!Number.isFinite(idleDays) || idleDays < 0) idleDays = DEFAULT_IDLE_DAYS;
		idleDays = Math.min(3650, Math.max(0, idleDays));
		const keepFactor = Number((1 - rate / 100).toFixed(6));
		return {
			enabled,
			ratePercent: rate,
			minIntervalDays: minInterval,
			bindDays,
			idleDays,
			keepFactor
		};
	}

	/** 登录闲置自然日：无 login_time 视为一直未登录（可砍）；有则按上海自然日差 */
	function loginIdleDaysOf(merchant, now = Date.now()) {
		const loginTs = Number(merchant && merchant.login_time) || 0;
		if (!(loginTs > 0)) {
			return { idleDays: Number.POSITIVE_INFINITY, loginYmd: '', hasLogin: false };
		}
		const loginYmd = shanghaiParts(loginTs).ymd;
		const todayYmd = shanghaiParts(now).ymd;
		return {
			idleDays: calendarDaysBetweenYmd(loginYmd, todayYmd),
			loginYmd,
			hasLogin: true
		};
	}

	function isMonthWhitelisted(merchant) {
		return !!(merchant && merchant.points_opt_month_whitelist);
	}

	function pendingBalanceOf(merchant) {
		if (!merchant) return 0;
		if (merchant.withdraw_pending_balance != null && merchant.withdraw_pending_balance !== '') {
			return floor2(merchant.withdraw_pending_balance);
		}
		return floor2(merchant.account_points);
	}

	async function resolveFirstBindTs(merchant) {
		const cached = Number(merchant && merchant.points_opt_first_bind_ts) || 0;
		if (cached > 0) return cached;
		const uid = String((merchant && (merchant.user_id || merchant._id)) || '');
		const docId = String((merchant && merchant._id) || '');
		const keys = [...new Set([uid, docId].filter(Boolean))];
		let minTs = 0;
		if (keys.length) {
			try {
				const r = await machineCol
					.where(
						_.and([
							{ is_deleted: _.neq(true) },
							{ is_bound: 1 },
							{ bind_user_id: _.in(keys) },
							{ bind_time: _.gt(0) }
						])
					)
					.field({ bind_time: true })
					.limit(200)
					.get();
				for (const row of r.data || []) {
					const bt = Number(row.bind_time || 0);
					if (!(bt > 0)) continue;
					if (!minTs || bt < minTs) minTs = bt;
				}
			} catch (e) {
				console.error('resolveFirstBindTs machines', e);
			}
		}
		const snap = Number(merchant && merchant.bind_time) || 0;
		if (snap > 0 && (!minTs || snap < minTs)) minTs = snap;
		if (minTs > 0 && merchant && merchant._id) {
			try {
				await merchantCollection.doc(merchant._id).update({
					points_opt_first_bind_ts: minTs
				});
				merchant.points_opt_first_bind_ts = minTs;
			} catch (e) {}
		}
		return minTs;
	}

	function bindDaysElapsed(firstBindTs, now = Date.now()) {
		if (!(firstBindTs > 0)) return 0;
		const from = shanghaiParts(firstBindTs).ymd;
		const to = shanghaiParts(now).ymd;
		return calendarDaysBetweenYmd(from, to);
	}

	/**
	 * 是否应在今天执行（不含开关/白名单，调用方先过滤）。
	 * 首砍：满绑定天数当天强制；逾期首砍与续砍按当月打乱日 + 追赶到今天。
	 * 排到今天后还须：最近登录距今 ≥ idleDays（无 login_time 可砍）；未满则本月后续可追赶。
	 */
	function shouldCutToday(merchant, cfg, firstBindTs, now = Date.now()) {
		const dayInfo = shanghaiParts(now);
		const elapsed = bindDaysElapsed(firstBindTs, now);
		const loginIdle = loginIdleDaysOf(merchant, now);
		if (elapsed < cfg.bindDays) {
			return {
				ok: false,
				reason: 'bind_days_not_met',
				elapsed,
				dayInfo,
				loginIdleDays: loginIdle.idleDays,
				loginYmd: loginIdle.loginYmd
			};
		}
		const lastYmd = safeText(merchant.points_opt_month_last_ymd, 16);
		const count = Math.max(0, Number(merchant.points_opt_month_count || 0) || 0);
		const lastYm = lastYmd ? lastYmd.slice(0, 7) : '';
		if (lastYm && lastYm === dayInfo.ym) {
			return {
				ok: false,
				reason: 'already_this_month',
				elapsed,
				dayInfo,
				lastYmd,
				count,
				loginIdleDays: loginIdle.idleDays,
				loginYmd: loginIdle.loginYmd
			};
		}
		if (lastYmd) {
			const gap = calendarDaysBetweenYmd(lastYmd, dayInfo.ymd);
			if (gap < cfg.minIntervalDays) {
				return {
					ok: false,
					reason: 'min_interval',
					elapsed,
					dayInfo,
					lastYmd,
					count,
					gap,
					loginIdleDays: loginIdle.idleDays,
					loginYmd: loginIdle.loginYmd
				};
			}
		}
		const isFirst = count <= 0 || !lastYmd;
		const exactFirstDue = isFirst && elapsed === cfg.bindDays;
		const dim = daysInMonth(dayInfo.year, dayInfo.month);
		const uid = String(merchant.user_id || merchant._id || '');
		const assigned = assignedDayOfMonth(uid, dayInfo.ym, dim);
		let scheduleOk = false;
		let reason = '';
		if (exactFirstDue) {
			scheduleOk = true;
			reason = 'first_due_today';
		} else if (assigned <= dayInfo.day) {
			scheduleOk = true;
			reason = isFirst ? 'first_backfill_batch' : 'monthly_batch';
		} else {
			return {
				ok: false,
				reason: 'assigned_later',
				elapsed,
				dayInfo,
				lastYmd,
				count,
				isFirst,
				assignedDay: assigned,
				loginIdleDays: loginIdle.idleDays,
				loginYmd: loginIdle.loginYmd
			};
		}
		// 已排到今天：再筛「满 N 天未登录」；未满则跳过且不占当月名额，本月后续可追赶
		const needIdle = Math.max(0, Number(cfg.idleDays) || 0);
		if (needIdle > 0 && loginIdle.hasLogin && loginIdle.idleDays < needIdle) {
			return {
				ok: false,
				reason: 'login_idle_not_met',
				elapsed,
				dayInfo,
				lastYmd,
				count,
				isFirst,
				assignedDay: assigned,
				loginIdleDays: loginIdle.idleDays,
				loginYmd: loginIdle.loginYmd,
				needIdleDays: needIdle
			};
		}
		return {
			ok: scheduleOk,
			reason,
			elapsed,
			dayInfo,
			lastYmd,
			count,
			isFirst,
			assignedDay: assigned,
			loginIdleDays: loginIdle.hasLogin ? loginIdle.idleDays : null,
			loginYmd: loginIdle.loginYmd
		};
	}

	function applySliceFactorInMemory(autoSlices, keepFactor) {
		const factor = Number(keepFactor);
		const diffs = [];
		let beforeTotal = 0;
		for (const s of autoSlices || []) {
			const cur = effectiveOf(s);
			beforeTotal = floor2(beforeTotal + cur);
			if (!(cur > 0)) continue;
			const nextSys = floor2(cur * factor);
			if (nextSys === cur) continue;
			diffs.push({
				_id: s._id,
				target_ym: s.target_ym,
				source_ym: s.source_ym,
				slice_index: s.slice_index,
				before: cur,
				after: nextSys
			});
			s.system_amount = nextSys;
			s.manual_amount = null;
			s.effective_amount = nextSys;
		}
		let afterTotal = 0;
		for (const s of autoSlices || []) afterTotal = floor2(afterTotal + effectiveOf(s));
		return {
			diffs,
			beforeTotal,
			afterTotal,
			cutTotal: floor2(beforeTotal - afterTotal)
		};
	}

	async function loadDeviceIdsForMerchant(merchant) {
		const uid = String((merchant && (merchant.user_id || merchant._id)) || '');
		const docId = String((merchant && merchant._id) || '');
		const keys = [...new Set([uid, docId].filter(Boolean))];
		const ids = [];
		if (!keys.length) return ids;
		try {
			const r = await machineCol
				.where(
					_.and([
						{ is_deleted: _.neq(true) },
						{ is_bound: 1 },
						{ bind_user_id: _.in(keys) }
					])
				)
				.field({ device_id: true })
				.limit(50)
				.get();
			for (const row of r.data || []) {
				const did = safeText(row.device_id, 80);
				if (did && !ids.includes(did)) ids.push(did);
			}
		} catch (e) {}
		const snap = safeText(merchant && merchant.device_id, 80);
		if (snap && !ids.includes(snap)) ids.push(snap);
		return ids;
	}

	async function optimizeMonthlyOne(merchant, options = {}) {
		const merchantUserId = String(merchant.user_id || merchant._id || '');
		const dryRun = !!options.dryRun;
		const force = !!options.force;
		const operator = options.operator || 'system';
		const batchId = options.batchId || '';
		const now = nowTs();
		const biz = options.biz || (await getBizSettings());
		const cfg = normalizeMonthlyConfig(biz);

		if (isMonthWhitelisted(merchant)) {
			return { action: 'skip_whitelist', merchantUserId };
		}

		if (!dryRun) {
			try {
				await deferredUnlock.syncMerchantDeferredUnlock(db, merchant, now, {
					claimValidDays: biz && biz.incomePacketClaimValidDays,
					optimizeConfig: biz && biz.optimizeConfig
				});
			} catch (e) {
				console.error('monthly optimize deferred unlock sync', e);
			}
		}

		const firstBindTs = await resolveFirstBindTs(merchant);
		if (!(firstBindTs > 0)) {
			return { action: 'skip_no_bind', merchantUserId };
		}

		const gate = force
			? (() => {
					const dayInfo = shanghaiParts(now);
					const elapsed = bindDaysElapsed(firstBindTs, now);
					const lastYmd = safeText(merchant.points_opt_month_last_ymd, 16);
					const count = Math.max(0, Number(merchant.points_opt_month_count || 0) || 0);
					if (elapsed < cfg.bindDays) {
						return { ok: false, reason: 'bind_days_not_met', elapsed, dayInfo, lastYmd, count };
					}
					if (lastYmd && lastYmd.slice(0, 7) === dayInfo.ym && !options.forceIgnoreMonth) {
						return { ok: false, reason: 'already_this_month', elapsed, dayInfo, lastYmd, count };
					}
					return {
						ok: true,
						reason: 'force',
						elapsed,
						dayInfo,
						lastYmd,
						count,
						isFirst: count <= 0 || !lastYmd
					};
			  })()
			: shouldCutToday(merchant, cfg, firstBindTs, now);

		const slices = await loadSlicesForMerchant(merchantUserId, { unclaimedOnly: true });
		const autoSlices = (slices || []).filter((s) => isAutoOptimizableSlice(s));
		const sliceCut = applySliceFactorInMemory(autoSlices, cfg.keepFactor);

		const beforePending = pendingBalanceOf(merchant);
		const afterPending = floor2(beforePending * cfg.keepFactor);
		const pendingCut = floor2(beforePending - afterPending);

		const beforeFrozen = floor2(merchant.frozen_amount);
		const afterFrozen = floor2(beforeFrozen * cfg.keepFactor);
		const frozenCut = floor2(beforeFrozen - afterFrozen);

		const poolPreview = await deferredUnlock.cutDeferredUnlockPool(db, merchant, cfg.keepFactor, now, {
			dryRun: true
		});
		const beforeDeferred = floor2(poolPreview.before);
		const afterDeferred = floor2(poolPreview.after);
		const deferredCut = floor2(poolPreview.cut);

		const beforeTotal = floor2(beforePending + sliceCut.beforeTotal + beforeFrozen + beforeDeferred);
		const afterTotal = floor2(afterPending + sliceCut.afterTotal + afterFrozen + afterDeferred);
		const cutTotal = floor2(beforeTotal - afterTotal);

		if (!gate.ok) {
			const idleOut =
				gate.loginIdleDays == null || !Number.isFinite(Number(gate.loginIdleDays))
					? null
					: Number(gate.loginIdleDays);
			return {
				action: 'skip',
				skipReason: gate.reason,
				merchantUserId,
				elapsed: gate.elapsed,
				assignedDay: gate.assignedDay,
				lastYmd: gate.lastYmd,
				count: gate.count,
				loginIdleDays: idleOut,
				loginYmd: gate.loginYmd,
				needIdleDays: gate.needIdleDays,
				beforeTotal,
				afterTotal,
				cutTotal,
				pendingCut,
				frozenCut,
				sliceCut: sliceCut.cutTotal,
				deferredCut,
				dryRun,
				cfg
			};
		}

		if (!dryRun) {
			if (sliceCut.diffs.length) {
				await applySliceDiffsToDb(sliceCut.diffs, autoSlices, now);
				await syncPendingPacketsForSlices(
					merchantUserId,
					sliceCut.diffs.map((d) => autoSlices.find((x) => x._id === d._id)).filter(Boolean)
				);
			}
			await deferredUnlock.cutDeferredUnlockPool(db, merchant, cfg.keepFactor, now);
			const nextCount = Math.max(0, Number(merchant.points_opt_month_count || 0) || 0) + 1;
			const dayInfo = gate.dayInfo || shanghaiParts(now);
			await merchantCollection.doc(merchant._id).update({
				account_points: afterPending,
				withdraw_pending_balance: afterPending,
				frozen_amount: afterFrozen,
				points_opt_month_count: nextCount,
				points_opt_month_last_at: now,
				points_opt_month_last_ymd: dayInfo.ymd,
				points_opt_first_bind_ts: firstBindTs,
				points_opt_update_time: now
			});
			merchant.account_points = afterPending;
			merchant.withdraw_pending_balance = afterPending;
			merchant.frozen_amount = afterFrozen;
			merchant.points_opt_month_count = nextCount;
			merchant.points_opt_month_last_at = now;
			merchant.points_opt_month_last_ymd = dayInfo.ymd;

			await addLog({
				batch_id: batchId,
				action: options.sim ? 'monthly_sim' : 'monthly_up',
				merchant_user_id: merchantUserId,
				operator,
				before_total: beforeTotal,
				after_total: afterTotal,
				cut_total: cutTotal,
				month_rate_percent: cfg.ratePercent,
				keep_factor: cfg.keepFactor,
				pending_before: beforePending,
				pending_after: afterPending,
				pending_cut: pendingCut,
				frozen_before: beforeFrozen,
				frozen_after: afterFrozen,
				frozen_cut: frozenCut,
				slice_before: sliceCut.beforeTotal,
				slice_after: sliceCut.afterTotal,
				slice_cut: sliceCut.cutTotal,
				deferred_unlock_before: beforeDeferred,
				deferred_unlock_after: afterDeferred,
				deferred_unlock_cut: deferredCut,
				slice_diffs: sliceCut.diffs,
				first_bind_ts: firstBindTs,
				bind_days_elapsed: gate.elapsed,
				opt_reason: gate.reason,
				assigned_day: gate.assignedDay || 0,
				remark: options.sim
					? `模拟月度优化砍 ${cfg.ratePercent}%（×${cfg.keepFactor}）`
					: `月度优化砍 ${cfg.ratePercent}%（×${cfg.keepFactor}；${gate.reason}）`,
				dry_run: false
			});
			try {
				if (typeof invalidateH5MerchantCaches === 'function') {
					await invalidateH5MerchantCaches(merchant);
				}
			} catch (e) {}
		}

		return {
			action: cutTotal > 0 || sliceCut.diffs.length ? 'upgraded' : 'upgraded_empty',
			merchantUserId,
			cutTotal,
			beforeTotal,
			afterTotal,
			pendingCut,
			frozenCut,
			sliceCut: sliceCut.cutTotal,
			deferredCut,
			diffCount: sliceCut.diffs.length,
			reason: gate.reason,
			assignedDay: gate.assignedDay || 0,
			elapsed: gate.elapsed,
			count: Math.max(0, Number(merchant.points_opt_month_count || 0) || 0),
			lastYmd: merchant.points_opt_month_last_ymd || '',
			dryRun,
			cfg
		};
	}

	async function pointsOptimizeMonthlyPreview(data = {}) {
		const merchantKey =
			data.merchantUserId || data.merchantId || data.userId || data.keyword || data.deviceId;
		const biz = await getBizSettings();
		const cfg = normalizeMonthlyConfig(biz);
		const enabled = cfg.enabled;

		const buildRow = async (m, r) => {
			const devices = await loadDeviceIdsForMerchant(m);
			const firstBindTs = Number(m.points_opt_first_bind_ts || 0) || (await resolveFirstBindTs(m));
			const lastYmd = safeText(m.points_opt_month_last_ymd, 16);
			return {
				id: m._id,
				userId: m.user_id || m._id,
				name: m.wx_nickname || '-',
				mobile: m.mobile || '',
				deviceIds: devices.join('、'),
				createTime: m.create_time ? formatTime(m.create_time) : '',
				createTs: Number(m.create_time || 0) || 0,
				firstBindTs,
				firstBindTime: firstBindTs ? formatTime(firstBindTs) : '',
				bindDaysElapsed: bindDaysElapsed(firstBindTs),
				loginIdleDays:
					r.loginIdleDays == null || !Number.isFinite(Number(r.loginIdleDays))
						? null
						: Number(r.loginIdleDays),
				optCount: Math.max(0, Number(m.points_opt_month_count || 0) || 0),
				lastOptDate: lastYmd || '',
				whitelist: isMonthWhitelisted(m),
				previewAction: r.action,
				skipReason: r.skipReason || '',
				previewBefore: Number(r.beforeTotal || 0),
				previewAfter: Number(r.afterTotal || 0),
				previewCut: Number(r.cutTotal || 0),
				assignedDay: r.assignedDay || 0
			};
		};

		if (merchantKey) {
			const merchant = await getMerchantByIdOrUserId(merchantKey);
			if (!merchant) return { code: 404, message: '未找到商户（请用商户编号或机具号）' };
			const r = await optimizeMonthlyOne(merchant, { dryRun: true, biz });
			const row = await buildRow(merchant, r);
			return {
				code: 0,
				message: 'ok',
				data: { enabled, cfg, list: [row], total: 1, page: 1, pageSize: 1 }
			};
		}

		const pageSize = Math.min(20, Math.max(1, Number(data.pageSize) || 10));
		const page = Math.max(1, Number(data.page) || 1);
		const skip = (page - 1) * pageSize;
		let total = 0;
		try {
			const countRes = await merchantCollection.count();
			total = Number(countRes.total || 0);
		} catch (e) {
			total = 0;
		}
		const res = await merchantCollection
			.field({
				_id: true,
				user_id: true,
				wx_nickname: true,
				mobile: true,
				device_id: true,
				create_time: true,
				bind_time: true,
				login_time: true,
				account_points: true,
				withdraw_pending_balance: true,
				frozen_amount: true,
				deferred_unlock_amount: true,
				points_opt_month_count: true,
				points_opt_month_last_ymd: true,
				points_opt_month_whitelist: true,
				points_opt_first_bind_ts: true
			})
			.orderBy('_id', 'asc')
			.skip(skip)
			.limit(pageSize)
			.get();
		const list = [];
		for (const m of res.data || []) {
			const r = await optimizeMonthlyOne(m, { dryRun: true, biz });
			list.push(await buildRow(m, r));
		}
		return {
			code: 0,
			message: 'ok',
			data: { enabled, cfg, list, total, page, pageSize }
		};
	}

	async function pointsOptimizeMonthlySimulate(data = {}, event = {}) {
		const key = safeText(data.merchantUserId || data.userId || data.merchantId, 80);
		if (!key) return { code: 400, message: '请指定商户 userId / _id' };
		const merchant = await getMerchantByIdOrUserId(key);
		if (!merchant) return { code: 404, message: '商户不存在' };
		if (isMonthWhitelisted(merchant)) {
			return {
				code: 0,
				message: '该商户在月度优化白名单中，模拟也不砍',
				data: { action: 'skip_whitelist', cutTotal: 0 }
			};
		}
		const biz = await getBizSettings();
		const operator = getOperator(event);
		const r = await optimizeMonthlyOne(merchant, {
			dryRun: false,
			force: true,
			forceIgnoreMonth: true,
			sim: true,
			operator,
			biz
		});
		if (r.action === 'skip' || r.action === 'skip_no_bind') {
			return {
				code: 0,
				message:
					r.skipReason === 'bind_days_not_met'
						? '未满绑定天数，无法模拟月度优化'
						: r.action === 'skip_no_bind'
							? '无第一台机具绑定时间'
							: r.skipReason === 'login_idle_not_met'
								? '未满未登录天数（模拟已忽略排期，仍可能因其它条件跳过）'
								: `跳过：${r.skipReason || r.action}`,
				data: r
			};
		}
		return {
			code: 0,
			message: `模拟月度优化完成，优化额 ${floor2(r.cutTotal || 0).toFixed(2)}`,
			data: r
		};
	}

	async function pointsOptimizeMonthlyRun(data = {}, event = {}) {
		const operator = getOperator(event) || 'cron';
		const biz = await getBizSettings();
		const cfg = normalizeMonthlyConfig(biz);
		if (!cfg.enabled) {
			await addLog({ action: 'skip_disabled', operator, remark: '月度优化总开关关闭' });
			return {
				code: 0,
				message: '月度优化总开关已关闭',
				data: { skipped: true, enabled: false }
			};
		}

		const dayInfo = shanghaiParts(nowTs());
		let batchId = safeText(data.batchId || data.taskId, 80);
		let task = null;
		if (batchId) {
			const tr = await taskCol.where({ batch_id: batchId }).limit(1).get();
			task = (tr.data || [])[0] || null;
		}
		const now = nowTs();
		if (!task) {
			batchId = `pom_${dayInfo.ymd}_${Math.random().toString(36).slice(2, 8)}`;
			const add = await taskCol.add({
				batch_id: batchId,
				kind: 'monthly',
				status: 'running',
				cursor: '',
				progress: 0,
				scanned: 0,
				upgraded: 0,
				skipped_whitelist: 0,
				skipped: 0,
				failed: 0,
				cut_total: 0,
				day_ymd: dayInfo.ymd,
				operator,
				create_time: now,
				update_time: now
			});
			task = {
				_id: add.id,
				batch_id: batchId,
				cursor: '',
				scanned: 0,
				upgraded: 0,
				skipped_whitelist: 0,
				skipped: 0,
				failed: 0,
				cut_total: 0
			};
		}

		const chunk = Math.min(40, Math.max(5, Number(data.chunkSize) || BATCH_PAGE));
		const cursor = safeText(data.cursor != null ? data.cursor : task.cursor, 80);
		const whereParts = [];
		if (cursor) whereParts.push({ _id: _.gt(cursor) });
		const where = whereParts.length ? whereParts[0] : {};
		const res = await merchantCollection
			.where(where)
			.field({
				_id: true,
				user_id: true,
				wx_nickname: true,
				bind_time: true,
				login_time: true,
				account_points: true,
				withdraw_pending_balance: true,
				frozen_amount: true,
				deferred_unlock_amount: true,
				points_opt_month_count: true,
				points_opt_month_last_ymd: true,
				points_opt_month_whitelist: true,
				points_opt_first_bind_ts: true,
				device_id: true
			})
			.orderBy('_id', 'asc')
			.limit(chunk)
			.get();
		const rows = res.data || [];
		let scanned = Number(task.scanned || 0);
		let upgraded = Number(task.upgraded || 0);
		let skippedWhitelist = Number(task.skipped_whitelist || 0);
		let skipped = Number(task.skipped || 0);
		let failed = Number(task.failed || 0);
		let cutTotal = Number(task.cut_total || 0);

		for (const m of rows) {
			scanned += 1;
			try {
				const r = await optimizeMonthlyOne(m, { dryRun: false, operator, biz, batchId });
				if (r.action === 'skip_whitelist') skippedWhitelist += 1;
				else if (r.action === 'upgraded' || r.action === 'upgraded_empty') {
					if (r.action === 'upgraded') {
						upgraded += 1;
						cutTotal = floor2(cutTotal + Number(r.cutTotal || 0));
					} else skipped += 1;
				} else skipped += 1;
			} catch (e) {
				failed += 1;
				console.error('optimizeMonthlyOne', m._id, e);
			}
		}

		const nextCursor = rows.length ? String(rows[rows.length - 1]._id) : cursor;
		const done = rows.length < chunk;
		await taskCol.doc(task._id).update({
			cursor: nextCursor,
			scanned,
			upgraded,
			skipped_whitelist: skippedWhitelist,
			skipped,
			failed,
			cut_total: cutTotal,
			status: done ? 'done' : 'running',
			progress: done ? 100 : Math.min(99, Number(task.progress || 0) + 1),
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
				skippedWhitelist,
				skipped,
				failed,
				cutTotal,
				enabled: true,
				dayYmd: dayInfo.ymd
			}
		};
	}

	return {
		normalizeMonthlyConfig,
		isMonthWhitelisted,
		optimizeMonthlyOne,
		pointsOptimizeMonthlyPreview,
		pointsOptimizeMonthlySimulate,
		pointsOptimizeMonthlyRun,
		shanghaiParts,
		bindDaysElapsed,
		resolveFirstBindTs
	};
}

module.exports = {
	createMonthlyOptimizeApi
};
