/**
 * 商户画像汇总：北京时间每天 17:00（晚上 5 点）分批刷新
 * 列表只读 hsy-merchant-profile-stats，避免实时扫流水慢查询
 */
'use strict';

exports.main = async () => {
	let batchId = '';
	let guard = 0;
	const summary = { scanned: 0, upgraded: 0, failed: 0, rounds: 0 };
	for (;;) {
		guard += 1;
		if (guard > 8000) break;
		const res = await uniCloud.callFunction({
			name: 'merchant',
			data: {
				action: 'merchantProfileRefreshRun',
				params: {
					batchId: batchId || undefined,
					chunkSize: 25
				}
			}
		});
		const body = (res && res.result) || {};
		if (body.code !== 0) {
			return {
				code: body.code || 500,
				message: body.message || '商户画像刷新失败',
				data: summary
			};
		}
		const d = body.data || {};
		batchId = d.batchId || batchId;
		summary.scanned = d.scanned || summary.scanned;
		summary.upgraded = d.upgraded || summary.upgraded;
		summary.failed = d.failed || summary.failed;
		summary.rounds += 1;
		if (d.done) break;
	}
	return { code: 0, message: 'ok', data: { batchId, ...summary } };
};
