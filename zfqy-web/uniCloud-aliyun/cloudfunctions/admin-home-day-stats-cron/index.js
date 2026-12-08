'use strict';

/**
 * 首页「数据统计」按天落库分批任务。
 * package.json 触发器（统一 7 位，末位年=*）：
 *   0 star/5 0-6 * * * *  （star 即星号，表示每 5 分钟）
 * 即每天 0–6 点每 5 分钟 tick 一次；每次只推进一个 step。
 * 超时建议 ≥ 300s；concurrency=1。
 */

async function callMerchant(action, data = {}) {
	const res = await uniCloud.callFunction({
		name: 'merchant',
		data: {
			action,
			data,
			uid: 'cron-admin-home-day-stats'
		}
	});
	return res.result || res;
}

exports.main = async (event) => {
	const triggerHint = event?.Time || event?.triggerTime || event?.triggerName || 'manual';
	console.log('[admin-home-day-stats-cron] start', triggerHint);
	const out = { daily: null, history: null };
	try {
		// 历史全量回填优先（控制台 start 后由专用 runner 每分钟接力；此处夜间窗口再帮跑一段）
		const histSt = await callMerchant('adminHomeDayStatsHistoryBackfill', { op: 'status' });
		if (histSt && histSt.code === 0 && histSt.data && histSt.data.running) {
			out.history = await callMerchant('adminHomeDayStatsHistoryBackfill', {
				op: 'run',
				budgetMs: 180000,
				maxSteps: 30
			});
			console.log('[admin-home-day-stats-cron] history', out.history && out.history.message);
		}

		out.daily = await callMerchant('adminHomeDayStatsTick', {});
		console.log('[admin-home-day-stats-cron] daily', out.daily && out.daily.message, out.daily && out.daily.data);
		return { code: 0, message: 'ok', data: out };
	} catch (e) {
		console.error('[admin-home-day-stats-cron] failed', e);
		return { code: 500, message: e?.message || '日统计分批任务失败', data: out };
	}
};
