'use strict';

const { shanghaiYearMonthFromTs, formatTimeMs } = require('./format-time-cn.js');

const RECORD_ACTIONS = [
	'login_week_up',
	'login_week_sim',
	'monthly_up',
	'monthly_sim',
	'manual_set',
	'manual_clear',
	'manual_cancel_opt'
];
const RECORD_ACTION_SET = new Set(RECORD_ACTIONS);
const CANCELABLE_ACTIONS = new Set([
	'login_week_up',
	'login_week_sim',
	'monthly_up',
	'monthly_sim',
	'manual_set',
	'manual_clear'
]);
const CANCEL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const ACTION_LABELS = {
	login_week_up: '登录周优化',
	login_week_sim: '模拟砍一周',
	monthly_up: '月度优化',
	monthly_sim: '模拟月度优化',
	manual_set: '人工改片',
	manual_clear: '人工改片',
	manual_cancel_opt: '人工取消优化'
};

function floorSigned2(n) {
	const x = Number(n);
	if (!Number.isFinite(x) || x === 0) return 0;
	const sign = x < 0 ? -1 : 1;
	const abs = Math.abs(x);
	const s = abs.toString();
	let floored = abs;
	if (/e\+/i.test(s)) floored = Math.floor(abs * 100 + 1e-9) / 100;
	else if (!/e-/i.test(s)) {
		const dot = s.indexOf('.');
		if (dot >= 0 && s.slice(dot + 1).length > 2) floored = Number(s.slice(0, dot + 3));
	}
	return sign * floored;
}

function addMonthsYm(ym, delta) {
	const [ys, ms] = String(ym || '').split('-');
	const y = Number(ys);
	const m = Number(ms);
	if (!Number.isFinite(y) || !Number.isFinite(m)) return '';
	const d = new Date(Date.UTC(y, m - 1 + Number(delta || 0), 1));
	return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function ymLabel(ym) {
	const [ys, ms] = String(ym || '').split('-');
	const y = Number(ys);
	const m = Number(ms);
	if (!Number.isFinite(y) || !Number.isFinite(m)) return String(ym || '-');
	return `${y}年 ${m} 月`;
}

function signedText(n) {
	const v = floorSigned2(n);
	if (v < 0) return v.toFixed(2);
	return v.toFixed(2);
}

function shanghaiYmd(ts) {
	const text = formatTimeMs(ts);
	return String(text || '')
		.slice(0, 10)
		.replace(/-/g, '');
}

function createOptimizeRecordApi(ctx) {
	const {
		db,
		_,
		logCol,
		sliceCol,
		packetCol,
		merchantCollection,
		effectiveOf,
		safeText,
		nowTs,
		formatTime,
		getMerchantByIdOrUserId,
		syncPendingPacketsForSlices,
		recalcFrozen,
		invalidateH5MerchantCaches,
		getOperator
	} = ctx;

	const seqCol = db.collection('hsy-points-optimize-seq');
	const opLogCol = db.collection('hsy-operation-logs');

	function pendingOf(merchant) {
		if (!merchant) return 0;
		if (merchant.account_points != null && merchant.account_points !== '') {
			return floorSigned2(merchant.account_points);
		}
		return floorSigned2(merchant.withdraw_pending_balance);
	}

	function sliceDiffList(row) {
		return Array.isArray(row && row.slice_diffs) ? row.slice_diffs : [];
	}

	function diffSliceId(d) {
		return String((d && (d._id || d.sliceId || d.slice_id)) || '').trim();
	}

	function bucketDeltas(optYm, diffs) {
		const buckets = {
			monthUnlock: 0,
			m1: 0,
			m2: 0,
			m3: 0,
			m4: 0,
			frozenFromSlices: 0
		};
		const m1 = addMonthsYm(optYm, 1);
		const m2 = addMonthsYm(optYm, 2);
		const m3 = addMonthsYm(optYm, 3);
		const m4 = addMonthsYm(optYm, 4);
		for (const d of diffs || []) {
			const before = Number(d.before);
			const after = Number(d.after);
			if (!Number.isFinite(before) || !Number.isFinite(after)) continue;
			const delta = floorSigned2(after - before);
			const ym = String(d.target_ym || '');
			if (ym === optYm) buckets.monthUnlock = floorSigned2(buckets.monthUnlock + delta);
			else if (ym === m1) buckets.m1 = floorSigned2(buckets.m1 + delta);
			else if (ym === m2) buckets.m2 = floorSigned2(buckets.m2 + delta);
			else if (ym === m3) buckets.m3 = floorSigned2(buckets.m3 + delta);
			else if (ym === m4) buckets.m4 = floorSigned2(buckets.m4 + delta);
			if (ym && ym > optYm) buckets.frozenFromSlices = floorSigned2(buckets.frozenFromSlices + delta);
		}
		return { buckets, m1, m2, m3, m4 };
	}

	async function nextOptId(ts) {
		const ymd = shanghaiYmd(ts || nowTs());
		if (!ymd) throw new Error('优化日期无效');
		for (let i = 0; i < 16; i += 1) {
			let row = null;
			try {
				const got = await seqCol.doc(ymd).get();
				row = got.data && (Array.isArray(got.data) ? got.data[0] : got.data);
			} catch (e) {
				row = null;
			}
			if (!row) {
				try {
					await seqCol.add({ _id: ymd, seq: 1, update_time: nowTs() });
					return `${ymd}000000001`;
				} catch (e) {
					continue;
				}
			}
			const cur = Math.max(0, Number(row.seq) || 0);
			const next = cur + 1;
			const upd = await seqCol.where({ _id: ymd, seq: cur }).update({
				seq: next,
				update_time: nowTs()
			});
			if (upd && Number(upd.updated || 0) > 0) {
				return `${ymd}${String(next).padStart(9, '0')}`;
			}
		}
		throw new Error('生成优化 id 失败');
	}

	async function enrichNewLog(doc) {
		const action = String((doc && doc.action) || '');
		if (!RECORD_ACTION_SET.has(action)) return doc;
		const ts = Number(doc.create_time || nowTs());
		const optYm = shanghaiYearMonthFromTs(ts);
		const diffs = sliceDiffList(doc);
		const { buckets, m1, m2, m3, m4 } = bucketDeltas(optYm, diffs);
		const pendingBefore = doc.pending_before != null ? floorSigned2(doc.pending_before) : null;
		const pendingAfter = doc.pending_after != null ? floorSigned2(doc.pending_after) : pendingBefore;
		const pendingDelta =
			doc.pending_delta != null
				? floorSigned2(doc.pending_delta)
				: pendingBefore != null && pendingAfter != null
					? floorSigned2(pendingAfter - pendingBefore)
					: 0;
		let frozenBefore = doc.frozen_before != null ? floorSigned2(doc.frozen_before) : null;
		let frozenAfter = doc.frozen_after != null ? floorSigned2(doc.frozen_after) : null;
		if (frozenBefore != null && frozenAfter == null) {
			frozenAfter = floorSigned2(frozenBefore + buckets.frozenFromSlices);
		}
		const frozenDelta =
			doc.frozen_delta != null
				? floorSigned2(doc.frozen_delta)
				: frozenBefore != null && frozenAfter != null
					? floorSigned2(frozenAfter - frozenBefore)
					: buckets.frozenFromSlices;
		const deferredDelta =
			doc.deferred_unlock_delta != null
				? floorSigned2(doc.deferred_unlock_delta)
				: doc.deferred_unlock_before != null && doc.deferred_unlock_after != null
					? floorSigned2(Number(doc.deferred_unlock_after) - Number(doc.deferred_unlock_before))
					: 0;
		const optId = doc.opt_id || (await nextOptId(ts));
		return Object.assign({}, doc, {
			opt_id: optId,
			opt_ym: optYm,
			cancelled: !!doc.cancelled,
			pending_before: pendingBefore,
			pending_after: pendingAfter,
			frozen_before: frozenBefore,
			frozen_after: frozenAfter,
			pending_delta: pendingDelta,
			frozen_delta: frozenDelta,
			month_unlock_delta: doc.month_unlock_delta != null ? floorSigned2(doc.month_unlock_delta) : buckets.monthUnlock,
			deferred_unlock_delta: deferredDelta,
			m1_ym: m1,
			m2_ym: m2,
			m3_ym: m3,
			m4_ym: m4,
			m1_delta: doc.m1_delta != null ? floorSigned2(doc.m1_delta) : buckets.m1,
			m2_delta: doc.m2_delta != null ? floorSigned2(doc.m2_delta) : buckets.m2,
			m3_delta: doc.m3_delta != null ? floorSigned2(doc.m3_delta) : buckets.m3,
			m4_delta: doc.m4_delta != null ? floorSigned2(doc.m4_delta) : buckets.m4
		});
	}

	async function lastFullUnbindTs(merchantUserId) {
		try {
			const r = await opLogCol
				.where({
					user_id: merchantUserId,
					action: 'unbind'
				})
				.orderBy('create_time', 'desc')
				.limit(1)
				.get();
			const row = r.data && r.data[0];
			return Number((row && row.create_time) || 0) || 0;
		} catch (e) {
			return 0;
		}
	}

	function cancelBlockReason(row, merchant, lastUnbindTs, now) {
		if (!row) return '记录不存在';
		if (!row.opt_id) return '旧数据无优化 id，不能取消';
		if (String(row.action || '') === 'manual_cancel_opt') return '取消记录不能再取消';
		if (!CANCELABLE_ACTIONS.has(String(row.action || ''))) return '该类型不能取消';
		if (row.cancelled) return '已取消过';
		if (now - Number(row.create_time || 0) > CANCEL_WINDOW_MS) return '优化超过 7 天，不能取消';
		const clearedAt = Number((merchant && merchant.upgrade_points_cleared_at) || 0) || 0;
		if (clearedAt > 0 && Number(row.create_time || 0) < clearedAt) return '升级清零前的优化不能取消';
		if (lastUnbindTs > 0 && Number(row.create_time || 0) < lastUnbindTs) return '全量解绑前的优化不能取消';
		return '';
	}

	function formatMonthCell(ym, delta) {
		return `${ymLabel(ym)}(${signedText(delta)})`;
	}

	function mapRecordRow(row, merchant, lastUnbindTs, now) {
		const optYm = row.opt_ym || shanghaiYearMonthFromTs(row.create_time);
		const diffs = sliceDiffList(row);
		const computed = bucketDeltas(optYm, diffs);
		const pendingDelta =
			row.pending_delta != null
				? Number(row.pending_delta)
				: row.pending_before != null && row.pending_after != null
					? Number(row.pending_after) - Number(row.pending_before)
					: 0;
		const frozenDelta =
			row.frozen_delta != null
				? Number(row.frozen_delta)
				: row.frozen_before != null && row.frozen_after != null
					? Number(row.frozen_after) - Number(row.frozen_before)
					: computed.buckets.frozenFromSlices;
		const monthUnlockDelta =
			row.month_unlock_delta != null ? Number(row.month_unlock_delta) : computed.buckets.monthUnlock;
		const deferredDelta =
			row.deferred_unlock_delta != null
				? Number(row.deferred_unlock_delta)
				: row.deferred_unlock_before != null && row.deferred_unlock_after != null
					? Number(row.deferred_unlock_after) - Number(row.deferred_unlock_before)
					: 0;
		const m1 = row.m1_ym || computed.m1;
		const m2 = row.m2_ym || computed.m2;
		const m3 = row.m3_ym || computed.m3;
		const m4 = row.m4_ym || computed.m4;
		const reason = cancelBlockReason(row, merchant, lastUnbindTs, now);
		const isCancelRow = String(row.action || '') === 'manual_cancel_opt';
		return {
			id: row._id,
			optId: row.opt_id || '',
			optDate: formatTime(row.create_time),
			optDateTs: Number(row.create_time || 0),
			action: row.action,
			actionLabel: ACTION_LABELS[row.action] || row.action,
			beforeTotal: floorSigned2(row.before_total),
			afterTotal: floorSigned2(row.after_total),
			pendingDelta: floorSigned2(pendingDelta),
			pendingText: signedText(pendingDelta),
			frozenDelta: floorSigned2(frozenDelta),
			frozenText: signedText(frozenDelta),
			m1Text: formatMonthCell(m1, row.m1_delta != null ? row.m1_delta : computed.buckets.m1),
			m2Text: formatMonthCell(m2, row.m2_delta != null ? row.m2_delta : computed.buckets.m2),
			m3Text: formatMonthCell(m3, row.m3_delta != null ? row.m3_delta : computed.buckets.m3),
			m4Text: formatMonthCell(m4, row.m4_delta != null ? row.m4_delta : computed.buckets.m4),
			monthUnlockDelta: floorSigned2(monthUnlockDelta),
			monthUnlockText: signedText(monthUnlockDelta),
			deferredDelta: floorSigned2(deferredDelta),
			deferredText: signedText(deferredDelta),
			cancelled: !!row.cancelled,
			canCancel: !reason,
			cancelReason: reason,
			hasOptId: !!row.opt_id,
			showCancel: !!row.opt_id && !isCancelRow
		};
	}

	function escapeRegExp(s) {
		return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	}

	async function pointsOptimizeMerchantRecords(data = {}) {
		const key = safeText(data.merchantUserId || data.userId || data.merchantId, 80);
		if (!key) return { code: 400, message: '请传入商户ID' };
		const merchant = await getMerchantByIdOrUserId(key);
		if (!merchant) return { code: 404, message: '商户不存在' };
		const merchantUserId = String(merchant.user_id || merchant._id || '');
		const page = Math.max(1, Number(data.page) || 1);
		const pageSize = Math.min(100, Math.max(1, Number(data.pageSize) || 20));
		const optIdKw = safeText(data.optId || data.optimizeId, 40);
		const action = safeText(data.action || data.optimizeType, 40);
		const timeStart = data.timeStart != null && data.timeStart !== '' ? Number(data.timeStart) : NaN;
		const timeEnd = data.timeEnd != null && data.timeEnd !== '' ? Number(data.timeEnd) : NaN;

		const whereParts = [{ merchant_user_id: merchantUserId }, { action: _.in(RECORD_ACTIONS) }];
		if (action) {
			if (action === 'manual_set') whereParts.push({ action: _.in(['manual_set', 'manual_clear']) });
			else whereParts.push({ action });
		}
		if (optIdKw) {
			whereParts.push({
				opt_id: new db.RegExp({
					regexp: escapeRegExp(optIdKw),
					options: 'i'
				})
			});
		}
		const timeConds = [];
		if (Number.isFinite(timeStart)) timeConds.push(_.gte(timeStart));
		if (Number.isFinite(timeEnd)) timeConds.push(_.lte(timeEnd));
		if (timeConds.length === 1) whereParts.push({ create_time: timeConds[0] });
		else if (timeConds.length > 1) whereParts.push({ create_time: _.and(timeConds) });

		const where = whereParts.length === 1 ? whereParts[0] : _.and(whereParts);
		const countRes = await logCol.where(where).count();
		const listRes = await logCol
			.where(where)
			.orderBy('create_time', 'desc')
			.skip((page - 1) * pageSize)
			.limit(pageSize)
			.get();
		const lastUnbindTs = await lastFullUnbindTs(merchantUserId);
		const now = nowTs();
		const list = (listRes.data || []).map((row) => mapRecordRow(row, merchant, lastUnbindTs, now));
		return {
			code: 0,
			message: 'ok',
			data: {
				list,
				total: Number(countRes.total || 0),
				page,
				pageSize
			}
		};
	}

	async function loadSliceForDiff(merchantUserId, diff) {
		const id = diffSliceId(diff);
		if (id) {
			try {
				const r = await sliceCol.doc(id).get();
				const row = r.data && (Array.isArray(r.data) ? r.data[0] : r.data);
				if (row) return row;
			} catch (e) {}
		}
		const targetYm = String(diff.target_ym || '');
		const sourceYm = String(diff.source_ym || '');
		const idx = Number(diff.slice_index);
		if (!targetYm || !sourceYm || !Number.isFinite(idx)) return null;
		const r = await sliceCol
			.where({
				merchant_user_id: merchantUserId,
				target_ym: targetYm,
				source_ym: sourceYm,
				slice_index: idx
			})
			.limit(1)
			.get();
		return (r.data && r.data[0]) || null;
	}

	async function reviveOptimizedPacket(slice, nextEff) {
		if (!slice || !(nextEff >= 0.01) || !packetCol) return;
		const packetId = String(slice.packet_id || '').trim();
		if (!packetId) return;
		try {
			const pr = await packetCol.doc(packetId).get();
			const p = pr.data && (Array.isArray(pr.data) ? pr.data[0] : pr.data);
			if (!p || p.status !== 'expired') return;
			if (!p.optimize_void) return;
			await packetCol.doc(packetId).update({
				status: 'pending',
				amount: nextEff,
				optimize_void: false,
				update_time: nowTs()
			});
			await sliceCol.doc(slice._id).update({
				packet_status: 'pending',
				update_time: nowTs()
			});
		} catch (e) {}
	}

	async function restoreOneRecord(row, merchant, operator) {
		const merchantUserId = String(merchant.user_id || merchant._id || '');
		const now = nowTs();
		const diffs = sliceDiffList(row);
		const changedSlices = [];
		let claimedRestore = 0;
		let movedRestore = 0;
		for (const diff of diffs) {
			const before = Number(diff.before);
			const after = Number(diff.after);
			if (!Number.isFinite(before) || !Number.isFinite(after)) continue;
			const restore = floorSigned2(before - after);
			if (Math.abs(restore) < 0.005) continue;
			const slice = await loadSliceForDiff(merchantUserId, diff);
			if (!slice || slice.is_deleted) {
				claimedRestore = floorSigned2(claimedRestore + restore);
				continue;
			}
			if (slice.is_claimed) {
				claimedRestore = floorSigned2(claimedRestore + restore);
				continue;
			}
			if (slice.moved_to_deferred_unlock) {
				movedRestore = floorSigned2(movedRestore + restore);
				continue;
			}
			const nextEff = floorSigned2(Math.max(0, Number(effectiveOf(slice) || 0) + restore));
			const nextSys = floorSigned2(Math.max(0, Number(slice.system_amount || 0) + restore));
			const patch = {
				effective_amount: nextEff,
				system_amount: nextSys,
				update_time: now,
				version: _.inc(1)
			};
			if (slice.manual_amount != null && slice.manual_amount !== '') {
				patch.manual_amount = floorSigned2(Math.max(0, Number(slice.manual_amount || 0) + restore));
				patch.effective_amount = patch.manual_amount;
			}
			await sliceCol.doc(slice._id).update(patch);
			const nextSlice = Object.assign({}, slice, {
				effective_amount: patch.effective_amount,
				system_amount: nextSys,
				manual_amount: patch.manual_amount != null ? patch.manual_amount : slice.manual_amount
			});
			changedSlices.push(nextSlice);
			await reviveOptimizedPacket(nextSlice, patch.effective_amount);
		}
		if (changedSlices.length && typeof syncPendingPacketsForSlices === 'function') {
			await syncPendingPacketsForSlices(merchantUserId, changedSlices);
		}

		const latest = (await getMerchantByIdOrUserId(merchant._id)) || merchant;
		const pendingRestore = floorSigned2(
			(row.pending_before != null && row.pending_after != null
				? Number(row.pending_before) - Number(row.pending_after)
				: 0) + claimedRestore
		);
		const nextPending = floorSigned2(Math.max(0, pendingOf(latest) + pendingRestore));
		const deferredRestore = floorSigned2(
			(row.deferred_unlock_before != null && row.deferred_unlock_after != null
				? Number(row.deferred_unlock_before) - Number(row.deferred_unlock_after)
				: -(Number(row.deferred_unlock_delta) || 0)) + movedRestore
		);
		const nextDeferred = floorSigned2(Math.max(0, Number(latest.deferred_unlock_amount || 0) + deferredRestore));
		const merchantPatch = {
			account_points: nextPending,
			withdraw_pending_balance: nextPending,
			deferred_unlock_amount: nextDeferred,
			update_time: now
		};
		const monthlyFrozen =
			row.frozen_before != null &&
			row.frozen_after != null &&
			(String(row.action) === 'monthly_up' || String(row.action) === 'monthly_sim');
		if (monthlyFrozen) {
			merchantPatch.frozen_amount = floorSigned2(
				Math.max(0, Number(latest.frozen_amount || 0) + (Number(row.frozen_before) - Number(row.frozen_after)))
			);
		}
		await merchantCollection.doc(latest._id).update(merchantPatch);
		if (!monthlyFrozen && typeof recalcFrozen === 'function') {
			try {
				await recalcFrozen(merchantUserId);
			} catch (e) {}
		}

		const cancelOptId = `QX${row.opt_id}`;
		await logCol.doc(row._id).update({
			cancelled: true,
			cancelled_at: now,
			cancel_opt_id: cancelOptId
		});

		const invert = (n) => floorSigned2(-(Number(n) || 0));
		const cancelDoc = await enrichNewLog({
			action: 'manual_cancel_opt',
			opt_id: cancelOptId,
			merchant_user_id: merchantUserId,
			operator,
			before_total: floorSigned2(row.after_total),
			after_total: floorSigned2(row.before_total),
			cut_total: invert(row.cut_total),
			pending_before: row.pending_after,
			pending_after: row.pending_before,
			frozen_before: row.frozen_after,
			frozen_after: row.frozen_before,
			deferred_unlock_before: row.deferred_unlock_after,
			deferred_unlock_after: row.deferred_unlock_before,
			pending_delta: invert(row.pending_delta),
			frozen_delta: invert(row.frozen_delta),
			month_unlock_delta: invert(row.month_unlock_delta),
			deferred_unlock_delta: invert(row.deferred_unlock_delta),
			m1_ym: row.m1_ym,
			m2_ym: row.m2_ym,
			m3_ym: row.m3_ym,
			m4_ym: row.m4_ym,
			m1_delta: invert(row.m1_delta),
			m2_delta: invert(row.m2_delta),
			m3_delta: invert(row.m3_delta),
			m4_delta: invert(row.m4_delta),
			opt_ym: row.opt_ym,
			slice_diffs: diffs.map((d) => ({
				_id: diffSliceId(d),
				sliceId: diffSliceId(d),
				target_ym: d.target_ym,
				source_ym: d.source_ym,
				slice_index: d.slice_index,
				before: d.after,
				after: d.before
			})),
			remark: `取消优化 ${row.opt_id}`,
			source_opt_id: row.opt_id,
			create_time: now,
			dry_run: false
		});
		await logCol.add(cancelDoc);
		try {
			if (typeof invalidateH5MerchantCaches === 'function') await invalidateH5MerchantCaches(latest);
		} catch (e) {}
		return { optId: row.opt_id, cancelOptId };
	}

	async function pointsOptimizeCancelRecords(data = {}, event = {}) {
		const key = safeText(data.merchantUserId || data.userId || data.merchantId, 80);
		if (!key) return { code: 400, message: '请传入商户ID' };
		const merchant = await getMerchantByIdOrUserId(key);
		if (!merchant) return { code: 404, message: '商户不存在' };
		const ids = [];
		if (Array.isArray(data.ids)) data.ids.forEach((x) => ids.push(safeText(x, 80)));
		if (data.id) ids.push(safeText(data.id, 80));
		const uniq = [...new Set(ids.filter(Boolean))];
		if (!uniq.length) return { code: 400, message: '请选择要取消的优化记录' };
		const operator =
			(typeof getOperator === 'function' && getOperator(event)) ||
			safeText(data.operator, 40) ||
			'admin';
		const lastUnbindTs = await lastFullUnbindTs(String(merchant.user_id || merchant._id || ''));
		const now = nowTs();
		const done = [];
		const skipped = [];
		for (const id of uniq) {
			const got = await logCol.doc(id).get();
			const row = got.data && (Array.isArray(got.data) ? got.data[0] : got.data);
			const reason = cancelBlockReason(row, merchant, lastUnbindTs, now);
			if (reason) {
				skipped.push({ id, reason });
				continue;
			}
			try {
				done.push(await restoreOneRecord(row, merchant, operator));
			} catch (e) {
				skipped.push({ id, reason: String((e && e.message) || e || '取消失败') });
			}
		}
		return {
			code: done.length ? 0 : 400,
			message: done.length ? `已取消 ${done.length} 笔` : (skipped[0] && skipped[0].reason) || '取消失败',
			data: { done, skipped }
		};
	}

	return {
		RECORD_ACTIONS,
		RECORD_ACTION_SET,
		enrichNewLog,
		pointsOptimizeMerchantRecords,
		pointsOptimizeCancelRecords
	};
}

module.exports = {
	createOptimizeRecordApi,
	RECORD_ACTIONS,
	RECORD_ACTION_SET
};
