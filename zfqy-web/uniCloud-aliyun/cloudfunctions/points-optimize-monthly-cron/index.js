/**
 * 月积分优化定时任务：北京时间每天 04:00 分批续跑
 * 总开关关闭时直接返回，不改数据
 */
'use strict';

exports.main = async () => {
	let batchId = '';
	let guard = 0;
	const summary = {
		scanned: 0,
		upgraded: 0,
		skippedWhitelist: 0,
		cutTotal: 0,
		rounds: 0,
		dayYmd: ''
	};
	for (;;) {
		guard += 1;
		if (guard > 5000) break;
		const res = await uniCloud.callFunction({
			name: 'points-optimize-admin',
			data: {
				action: 'pointsOptimizeMonthlyRun',
				params: {
					batchId: batchId || undefined,
					chunkSize: 20
				}
			}
		});
		const body = (res && res.result) || {};
		if (body.code !== 0) {
			return { code: body.code || 500, message: body.message || '月度优化任务失败', data: summary };
		}
		const d = body.data || {};
		if (d.skipped && d.enabled === false) {
			return { code: 0, message: '月度优化总开关已关闭', data: d };
		}
		batchId = d.batchId || batchId;
		summary.scanned = d.scanned || summary.scanned;
		summary.upgraded = d.upgraded || summary.upgraded;
		summary.skippedWhitelist = d.skippedWhitelist || summary.skippedWhitelist;
		summary.cutTotal = d.cutTotal || summary.cutTotal;
		summary.dayYmd = d.dayYmd || summary.dayYmd;
		summary.rounds += 1;
		if (d.done) break;
	}
	return { code: 0, message: 'ok', data: { batchId, ...summary } };
};
