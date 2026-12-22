'use strict';

/**
 * 待返还积分
 * - 上线月 2026-12 起，每月结束时只把「档位不够、当月没释放」的片累加进池
 * - 本月档位超过应到期片最大值后，每多 1 万返 min(7.6, 余额)，按档拆待领取
 * - 应到期片最大值 N=0 时，本月每满 1 万就返一档
 * - 返还后未领计入本月待解锁；过期不回池；掉档未领回池，已领扣待提现
 */

const subsidyEngine = require('./subsidy-engine.js');

const START_YM = '2026-12';
const RETURN_PER_TIER = Number(subsidyEngine.POINTS_PER_MONTH || 7.6);
const PACKET_KIND = 'deferred_unlock_return';
const TIER_DROP_REASON = 'deferred_unlock_tier_drop';
const TIER_DROP_CLAIMED_REASON = 'deferred_unlock_tier_drop_claimed';

function floorYuan2(n) {
	return subsidyEngine.floorYuan2(n);
}

function ymOf(ts) {
	return subsidyEngine.monthNoFromTs(ts);
}

function addMonths(ym, delta) {
	return subsidyEngine.addMonths(ym, delta);
}

function extraReturnTiers(monthTiers, maxDueSlices) {
	const t = Math.max(0, Math.floor(Number(monthTiers) || 0));
	const n = Math.max(0, Math.floor(Number(maxDueSlices) || 0));
	if (n <= 0) return t;
	return Math.max(0, t - n);
}

function returnDedupKey(uid, ym, tier) {
	return `defer_ret_${uid}_${ym}_${tier}`;
}

function merchantUid(merchant) {
	return String((merchant && (merchant.user_id || merchant._id)) || '').trim();
}

function upgradeClearedAt(merchant) {
	return Math.max(0, Number(merchant && merchant.upgrade_points_cleared_at) || 0);
}

async function loadMerchant(db, merchantOrId) {
	if (
		merchantOrId &&
		merchantOrId._id &&
		Object.prototype.hasOwnProperty.call(merchantOrId, 'deferred_unlock_amount')
	) {
		return merchantOrId;
	}
	const key = String((merchantOrId && (merchantOrId.user_id || merchantOrId._id)) || merchantOrId || '').trim();
	if (!key) return null;
	const res = await db
		.collection('hsy-merchant-users')
		.where(db.command.or([{ _id: key }, { user_id: key }]))
		.limit(1)
		.get();
	return (res.data && res.data[0]) || null;
}

async function writeLog(db, merchant, action, content, extra, nowTs) {
	try {
		await db.collection('hsy-operation-logs').add(
			Object.assign(
				{
					user_id: merchantUid(merchant),
					user_name: (merchant && (merchant.wx_nickname || merchant.mobile)) || merchantUid(merchant),
					action,
					module: 'points',
					target_id: merchant && merchant._id,
					target_name: (merchant && (merchant.wx_nickname || merchant.mobile || merchant._id)) || '',
					content: String(content || '').slice(0, 500),
					operator_source: 'system',
					operator: 'deferred_unlock',
					create_time: nowTs || Date.now()
				},
				extra || {}
			)
		);
	} catch (e) {}
}

async function writeMerchantPool(db, merchant, patch) {
	if (!merchant || !merchant._id) return;
	await db.collection('hsy-merchant-users').doc(merchant._id).update(
		Object.assign({ update_time: Date.now() }, patch)
	);
	Object.assign(merchant, patch);
}

async function loadEligibleTrades(db, merchant, startTs, endTs) {
	const uid = merchantUid(merchant);
	if (!uid) return [];
	const _ = db.command;
	const cleared = upgradeClearedAt(merchant);
	const from = Math.max(Number(startTs || 0), cleared || 0);
	const to = Number(endTs || Date.now());
	const where = _.and([
		subsidyEngine.buildEligibleSubsidyTradeWhere(db, uid),
		{ create_time: _.gte(from).and(_.lte(to)) }
	]);
	return subsidyEngine.fetchAllQueryPages(db, 'hsy-machine-trades', where, {
		field: {
			_id: true,
			trade_no: true,
			amount: true,
			release_amount: true,
			release_ratio: true,
			create_time: true
		},
		orderBy: { field: 'create_time', direction: 'asc' }
	});
}

function flowByYmFromTrades(trades, nowTs) {
	const map = {};
	for (const t of trades || []) {
		const ym = ymOf(t.create_time || nowTs);
		map[ym] = floorYuan2((map[ym] || 0) + Number(t.amount || 0));
	}
	return map;
}

function dueSlicesByTarget(trades, nowTs, optimizeConfig) {
	const sourceSlicesByYm = subsidyEngine.buildDeferredSlicesByMonth(trades, nowTs, 10000, optimizeConfig);
	const due = {};
	Object.keys(sourceSlicesByYm).forEach((srcYm) => {
		const slices = sourceSlicesByYm[srcYm] || [];
		for (let k = 1; k <= 4; k += 1) {
			const targetYm = addMonths(srcYm, k);
			if (!due[targetYm]) due[targetYm] = {};
			due[targetYm][srcYm] = slices.slice();
		}
	});
	return due;
}

function maxDueFromTheory(dueByTarget, targetYm) {
	const srcMap = (dueByTarget && dueByTarget[targetYm]) || {};
	let max = 0;
	Object.keys(srcMap).forEach((src) => {
		const slices = Array.isArray(srcMap[src]) ? srcMap[src] : [];
		max = Math.max(max, slices.length);
	});
	return max;
}

function maxDueFromLedger(rows, targetYm) {
	const bySource = {};
	for (const row of rows || []) {
		if (String(row.target_ym || '') !== String(targetYm)) continue;
		const src = String(row.source_ym || '');
		const idx = Number(row.slice_index);
		if (!src || !Number.isFinite(idx) || idx < 0) continue;
		bySource[src] = Math.max(bySource[src] || 0, idx + 1);
	}
	let max = 0;
	Object.keys(bySource).forEach((k) => {
		max = Math.max(max, bySource[k] || 0);
	});
	return max;
}

async function loadSliceRows(db, uid, whereExtra) {
	const _ = db.command;
	const where = _.and([
		{ merchant_user_id: uid },
		{ is_deleted: _.neq(true) },
		whereExtra || {}
	]);
	return subsidyEngine.fetchAllQueryPages(db, 'hsy-points-slice-state', where, {
		field: {
			_id: true,
			target_ym: true,
			source_ym: true,
			slice_index: true,
			effective_amount: true,
			is_claimed: true,
			moved_to_deferred_unlock: true
		}
	});
}

async function pendingReturnPackets(db, uid, ym) {
	const where = {
		merchant_user_id: uid,
		subsidy_kind: PACKET_KIND,
		is_deleted: false
	};
	if (ym) where.month_no = ym;
	return subsidyEngine.fetchAllQueryPages(db, 'hsy-income-packets', where, {
		field: {
			_id: true,
			amount: true,
			status: true,
			month_no: true,
			subsidy_block_index: true,
			dedup_key: true,
			expire_time: true,
			cancel_reason: true
		}
	});
}

function isLivePendingReturn(p, nowTs) {
	if (!p || String(p.status || '') !== 'pending') return false;
	if (p.expire_time && Number(p.expire_time) < Number(nowTs || Date.now())) return false;
	return floorYuan2(p.amount) >= 0.01;
}

async function sumPendingReturnAmount(db, uid, ym, nowTs) {
	const rows = await pendingReturnPackets(db, uid, ym);
	let sum = 0;
	for (const p of rows || []) {
		if (!isLivePendingReturn(p, nowTs)) continue;
		sum = floorYuan2(sum + Number(p.amount || 0));
	}
	return sum;
}

async function batchSumPendingReturnAmount(db, uids, ym, nowTs) {
	const map = new Map();
	const list = [...new Set((uids || []).map((x) => String(x || '').trim()).filter(Boolean))];
	for (const uid of list) map.set(uid, 0);
	if (!list.length) return map;
	const _ = db.command;
	const CHUNK = 100;
	for (let i = 0; i < list.length; i += CHUNK) {
		const part = list.slice(i, i + CHUNK);
		const rows = await subsidyEngine.fetchAllQueryPages(
			db,
			'hsy-income-packets',
			{
				merchant_user_id: _.in(part),
				subsidy_kind: PACKET_KIND,
				status: 'pending',
				is_deleted: false,
				month_no: ym
			},
			{
				field: {
					merchant_user_id: true,
					amount: true,
					status: true,
					expire_time: true
				}
			}
		);
		for (const p of rows || []) {
			if (!isLivePendingReturn(p, nowTs)) continue;
			const uid = String(p.merchant_user_id || '').trim();
			if (!uid || !map.has(uid)) continue;
			map.set(uid, floorYuan2((map.get(uid) || 0) + Number(p.amount || 0)));
		}
	}
	return map;
}

function theoryUnreleasedAmount(dueByTarget, targetYm, tiers) {
	const srcMap = (dueByTarget && dueByTarget[targetYm]) || {};
	let sum = 0;
	Object.keys(srcMap).forEach((src) => {
		const slices = Array.isArray(srcMap[src]) ? srcMap[src] : [];
		for (let i = Math.max(0, tiers); i < slices.length; i += 1) {
			sum = floorYuan2(sum + Number(slices[i] || 0));
		}
	});
	return sum;
}

async function accrueEndedMonths(db, merchant, nowTs, ctx = {}) {
	const uid = merchantUid(merchant);
	if (!uid) return { accrued: 0, pool: floorYuan2(merchant.deferred_unlock_amount || 0) };
	const curYm = ymOf(nowTs);
	let cursor = String(merchant.deferred_unlock_accrued_ym || '');
	if (!cursor || cursor < addMonths(START_YM, -1)) cursor = addMonths(START_YM, -1);
	let accruedYm = cursor;
	let pool = floorYuan2(merchant.deferred_unlock_amount || 0);
	let addedTotal = 0;
	const trades = ctx.trades || [];
	const flowByYm = ctx.flowByYm || flowByYmFromTrades(trades, nowTs);
	const dueByTarget = ctx.dueByTarget || dueSlicesByTarget(trades, nowTs, ctx.optimizeConfig);
	const sliceRows =
		ctx.sliceRows ||
		(await loadSliceRows(db, uid, {
			target_ym: db.command.gte(START_YM).and(db.command.lt(curYm))
		}));

	while (true) {
		const nextYm = addMonths(accruedYm, 1);
		if (!nextYm || nextYm >= curYm) break;
		if (nextYm < START_YM) {
			accruedYm = nextYm;
			continue;
		}
		const flow = Number(flowByYm[nextYm] || 0);
		const tiers = Math.floor(flow / 10000);
		let monthAdd = 0;
		const markIds = [];
		let ledgerHit = 0;
		for (const row of sliceRows || []) {
			if (String(row.target_ym || '') !== nextYm) continue;
			ledgerHit += 1;
			if (row.is_claimed) continue;
			if (row.moved_to_deferred_unlock) continue;
			const idx = Number(row.slice_index);
			if (!Number.isFinite(idx) || idx < tiers) continue;
			monthAdd = floorYuan2(monthAdd + Number(row.effective_amount || 0));
			if (row._id) markIds.push(row._id);
		}
		if (!ledgerHit) {
			monthAdd = theoryUnreleasedAmount(dueByTarget, nextYm, tiers);
		}
		if (monthAdd > 0) {
			pool = floorYuan2(pool + monthAdd);
			addedTotal = floorYuan2(addedTotal + monthAdd);
		}
		for (const id of markIds) {
			try {
				await db.collection('hsy-points-slice-state').doc(id).update({
					moved_to_deferred_unlock: true,
					update_time: nowTs
				});
			} catch (e) {}
		}
		if (monthAdd > 0) {
			await writeLog(
				db,
				merchant,
				'deferred_unlock_accrue',
				`${nextYm} 未释放分片累加待返还 ${monthAdd.toFixed(2)}，池余额 ${pool.toFixed(2)}`,
				{ deferred_unlock_amount: pool, accrue_ym: nextYm, accrue_amount: monthAdd },
				nowTs
			);
		}
		accruedYm = nextYm;
	}

	if (addedTotal > 0 || String(merchant.deferred_unlock_accrued_ym || '') !== accruedYm) {
		await writeMerchantPool(db, merchant, {
			deferred_unlock_amount: pool,
			deferred_unlock_accrued_ym: accruedYm
		});
	}
	return { accrued: addedTotal, pool };
}

async function clawbackClaimedReturn(db, merchant, amount, nowTs) {
	const deduct = floorYuan2(amount);
	if (!(deduct > 0) || !merchant || !merchant._id) return 0;
	const cur =
		merchant.withdraw_pending_balance != null && merchant.withdraw_pending_balance !== ''
			? Number(merchant.withdraw_pending_balance || 0)
			: Number(merchant.account_points || 0);
	const next = floorYuan2(Math.max(0, cur - deduct));
	await db.collection('hsy-merchant-users').doc(merchant._id).update({
		account_points: next,
		withdraw_pending_balance: next,
		pending_withdraw: next,
		update_time: nowTs
	});
	merchant.account_points = next;
	merchant.withdraw_pending_balance = next;
	merchant.pending_withdraw = next;
	return floorYuan2(cur - next);
}

function pickTierPacket(packets, tier) {
	const list = (packets || []).filter((p) => Number(p.subsidy_block_index) === Number(tier));
	if (!list.length) return null;
	const rank = (p) => {
		const st = String(p.status || '');
		if (st === 'pending') return 1;
		if (st === 'claimed') return 2;
		if (st === 'expired') return 3;
		if (st === 'cancelled') return 4;
		return 5;
	};
	list.sort((a, b) => rank(a) - rank(b));
	return list[0];
}

async function syncReturnsForCurrentMonth(db, merchant, nowTs, options = {}, ctx = {}) {
	const uid = merchantUid(merchant);
	if (!uid) return { returned: 0 };
	const curYm = ymOf(nowTs);
	const flowByYm = ctx.flowByYm || {};
	const flow =
		options.monthFlow != null ? Number(options.monthFlow || 0) : Number(flowByYm[curYm] || 0);
	const tiers = Math.floor(Number(flow || 0) / 10000);
	const sliceRows = ctx.curSliceRows || (await loadSliceRows(db, uid, { target_ym: curYm }));
	const theoryN = maxDueFromTheory(ctx.dueByTarget, curYm);
	const ledgerN = maxDueFromLedger(sliceRows, curYm);
	const maxDue = Math.max(theoryN, ledgerN);
	const extra = extraReturnTiers(tiers, maxDue);
	const packets = await pendingReturnPackets(db, uid, curYm);

	let pool = floorYuan2(merchant.deferred_unlock_amount || 0);

	const dropTiers = [];
	for (const p of packets || []) {
		const tier = Number(p.subsidy_block_index);
		if (!Number.isFinite(tier) || tier <= extra) continue;
		dropTiers.push(p);
	}
	dropTiers.sort((a, b) => Number(b.subsidy_block_index || 0) - Number(a.subsidy_block_index || 0));
	for (const p of dropTiers) {
		const amt = floorYuan2(p.amount || 0);
		const st = String(p.status || '');
		const expiredPending =
			st === 'pending' && p.expire_time && Number(p.expire_time) < Number(nowTs || Date.now());
		if (expiredPending) {
			await db.collection('hsy-income-packets').doc(p._id).update({
				status: 'expired',
				update_time: nowTs
			});
		} else if (st === 'pending') {
			await db.collection('hsy-income-packets').doc(p._id).update({
				status: 'cancelled',
				cancel_reason: TIER_DROP_REASON,
				update_time: nowTs
			});
			pool = floorYuan2(pool + amt);
			await writeLog(
				db,
				merchant,
				'deferred_unlock_tier_drop',
				`掉档退回未领返还 第${p.subsidy_block_index}档 ${amt.toFixed(2)}，池余额 ${pool.toFixed(2)}`,
				{ packet_id: p._id, amount: amt, deferred_unlock_amount: pool },
				nowTs
			);
		} else if (st === 'claimed') {
			const clawed = await clawbackClaimedReturn(db, merchant, amt, nowTs);
			await db.collection('hsy-income-packets').doc(p._id).update({
				status: 'cancelled',
				cancel_reason: TIER_DROP_CLAIMED_REASON,
				update_time: nowTs
			});
			await writeLog(
				db,
				merchant,
				'deferred_unlock_tier_drop',
				`掉档回冲已领返还 第${p.subsidy_block_index}档 ${clawed.toFixed(2)}`,
				{ packet_id: p._id, amount: clawed },
				nowTs
			);
		}
	}

	const claimValidMs = subsidyEngine.resolveIncomePacketClaimValidMs(options);
	let created = 0;
	for (let tier = 1; tier <= extra; tier += 1) {
		const exist = pickTierPacket(packets, tier);
		const st = exist ? String(exist.status || '') : '';
		if (exist && (st === 'pending' || st === 'claimed' || st === 'expired')) continue;
		const amt = floorYuan2(Math.min(RETURN_PER_TIER, pool));
		if (!(amt >= 0.01)) break;
		const claimWindow = subsidyEngine.buildIncomePacketClaimWindow(nowTs, claimValidMs);
		const unlockNeed = (maxDue + tier) * 10000;
		if (exist && st === 'cancelled') {
			try {
				await db.collection('hsy-income-packets').doc(exist._id).update({
					status: 'pending',
					amount: amt,
					cancel_reason: '',
					expire_time: claimWindow.expire_time,
					claim_open_time: claimWindow.claim_open_time,
					unlock_flow_yuan: unlockNeed,
					update_time: nowTs
				});
				pool = floorYuan2(pool - amt);
				created = floorYuan2(created + amt);
			} catch (e) {
				console.error('restore deferred return packet', e);
			}
			continue;
		}
		try {
			await db.collection('hsy-income-packets').add({
				merchant_user_id: uid,
				month_no: curYm,
				title: `待返还积分返还 第${tier}档`,
				amount: amt,
				status: 'pending',
				create_time: nowTs,
				update_time: nowTs,
				is_deleted: false,
				expire_time: claimWindow.expire_time,
				claim_open_time: claimWindow.claim_open_time,
				subsidy_kind: PACKET_KIND,
				dedup_key: returnDedupKey(uid, curYm, tier),
				subsidy_flow_month: curYm,
				subsidy_block_index: tier,
				installment_index: 2,
				unlock_flow_yuan: unlockNeed
			});
			pool = floorYuan2(pool - amt);
			created = floorYuan2(created + amt);
		} catch (e) {
			const msg = String((e && (e.message || e.errMsg)) || e || '');
			if (!/duplicate|E11000|unique|已存在|重复/i.test(msg)) throw e;
		}
	}

	if (created > 0) {
		await writeLog(
			db,
			merchant,
			'deferred_unlock_return',
			`本月档位 ${tiers}、应到期片最大 ${maxDue}，返还待领取 ${created.toFixed(2)}，池余额 ${pool.toFixed(2)}`,
			{ return_amount: created, deferred_unlock_amount: pool, month_tiers: tiers, max_due_slices: maxDue },
			nowTs
		);
	}

	if (floorYuan2(merchant.deferred_unlock_amount || 0) !== pool) {
		await writeMerchantPool(db, merchant, { deferred_unlock_amount: pool });
	}
	return { extra, created, pool, maxDue, tiers };
}

async function buildSyncContext(db, merchant, nowTs, options = {}) {
	const curYm = ymOf(nowTs);
	const lookbackStartYm = addMonths(START_YM, -4);
	const { start } = subsidyEngine.monthStartEndTs(lookbackStartYm);
	const { end } = subsidyEngine.monthStartEndTs(curYm);
	const trades = await loadEligibleTrades(db, merchant, start || 0, end || nowTs);
	const flowByYm = flowByYmFromTrades(trades, nowTs);
	const dueByTarget = dueSlicesByTarget(trades, nowTs, options.optimizeConfig);
	return { trades, flowByYm, dueByTarget, optimizeConfig: options.optimizeConfig };
}

async function syncMerchantDeferredUnlock(db, merchantOrId, nowTs, options = {}) {
	const merchant = await loadMerchant(db, merchantOrId);
	if (!merchant || !merchant._id) return null;
	const now = Number(nowTs || Date.now());
	const ctx = options.ctx || (await buildSyncContext(db, merchant, now, options));
	const uid = merchantUid(merchant);
	ctx.sliceRows = await loadSliceRows(db, uid, {
		target_ym: db.command.gte(START_YM)
	});
	ctx.curSliceRows = (ctx.sliceRows || []).filter((r) => String(r.target_ym || '') === ymOf(now));
	await accrueEndedMonths(db, merchant, now, ctx);
	const ret = await syncReturnsForCurrentMonth(db, merchant, now, options, ctx);
	const pendingReturn = await sumPendingReturnAmount(db, uid, ymOf(now), now);
	return Object.assign(
		{
			pendingReturn,
			pool: floorYuan2(merchant.deferred_unlock_amount || 0)
		},
		ret
	);
}

async function clearDeferredUnlock(db, merchantOrId, nowTs, reason) {
	const merchant = await loadMerchant(db, merchantOrId);
	if (!merchant) return { cleared: 0 };
	const uid = merchantUid(merchant);
	const now = Number(nowTs || Date.now());
	const before = floorYuan2(merchant.deferred_unlock_amount || 0);
	const packets = await pendingReturnPackets(db, uid);
	for (const p of packets || []) {
		if (String(p.status || '') !== 'pending') continue;
		try {
			await db.collection('hsy-income-packets').doc(p._id).update({
				status: 'cancelled',
				cancel_reason: String(reason || 'deferred_unlock_clear').slice(0, 80),
				update_time: now
			});
		} catch (e) {}
	}
	await writeMerchantPool(db, merchant, {
		deferred_unlock_amount: 0,
		deferred_unlock_accrued_ym: ymOf(now)
	});
	if (before > 0) {
		await writeLog(
			db,
			merchant,
			'deferred_unlock_clear',
			`待返还积分清零 ${before.toFixed(2)}（${String(reason || 'clear')}）`,
			{ deferred_unlock_before: before, reason: String(reason || 'clear') },
			now
		);
	}
	return { cleared: before };
}

async function cutDeferredUnlockPool(db, merchantOrId, factor, nowTs, options = {}) {
	const merchant = await loadMerchant(db, merchantOrId);
	if (!merchant) return { before: 0, after: 0, cut: 0 };
	const f = Math.max(0, Math.min(1, Number(factor) || 0));
	const before = floorYuan2(merchant.deferred_unlock_amount || 0);
	const after = floorYuan2(before * f);
	if (!options.dryRun && after !== before) {
		await writeMerchantPool(db, merchant, { deferred_unlock_amount: after });
		await writeLog(
			db,
			merchant,
			'deferred_unlock_optimize',
			`待返还积分优化 ${before.toFixed(2)} → ${after.toFixed(2)}（×${f}）`,
			{ deferred_unlock_before: before, deferred_unlock_after: after, keep_factor: f },
			nowTs || Date.now()
		);
	}
	return { before, after, cut: floorYuan2(before - after) };
}

module.exports = {
	START_YM,
	RETURN_PER_TIER,
	PACKET_KIND,
	extraReturnTiers,
	syncMerchantDeferredUnlock,
	sumPendingReturnAmount,
	batchSumPendingReturnAmount,
	clearDeferredUnlock,
	cutDeferredUnlockPool,
	accrueEndedMonths
};
