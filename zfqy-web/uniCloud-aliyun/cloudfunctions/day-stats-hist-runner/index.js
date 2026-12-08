'use strict';

/**
 * 首页数据统计「历史回填」自动接力。
 * 每分钟触发一次：若 Redis 中有 history 任务，则批跑一段（单日分步，受时间预算限制）。
 * 云函数名 day-stats-hist-runner（阿里云名称 ≤30 字符）。
 * 与夜间 day-stats-cron 独立；请与 merchant 一并上传。
 *
 * 控制台只需 start 一次：
 *   action: adminHomeDayStatsHistoryBackfill, data: { op: 'start' }
 * 已 start 过的任务继续跑：
 *   data: { op: 'run' }  // 可选，定时器也会自动跑
 */

async function callMerchant(action, data = {}) {
	const res = await uniCloud.callFunction({
		name: 'merchant',
		data: {
			action,
			data,
			uid: 'cron-admin-home-day-stats-history'
		}
	});
	return res.result || res;
}

exports.main = async (event) => {
	const triggerHint = event?.Time || event?.triggerTime || event?.triggerName || event?.source || 'manual';
	console.log('[day-stats-hist-runner] start', triggerHint);

	try {
		const st = await callMerchant('adminHomeDayStatsHistoryBackfill', { op: 'status' });
		const running = !!(st && st.code === 0 && st.data && st.data.running);
		if (!running) {
			return {
				code: 0,
				message: 'idle',
				data: { running: false, triggerHint }
			};
		}

		const batch = await callMerchant('adminHomeDayStatsHistoryBackfill', {
			op: 'run',
			budgetMs: 200000,
			maxSteps: 40
		});
		console.log(
			'[day-stats-hist-runner] batch',
			batch && batch.message,
			batch && batch.data && batch.data.progress
		);
		return batch || { code: 500, message: 'empty' };
	} catch (e) {
		console.error('[day-stats-hist-runner] failed', e);
		return { code: 500, message: e?.message || '历史回填 runner 失败' };
	}
};
