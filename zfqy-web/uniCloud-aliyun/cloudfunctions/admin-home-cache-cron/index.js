'use strict';

// 管理端首页统计 Redis 预热。
// 阿里云定时触发器（控制台粘贴整段）：["cron:0 */15 * * * *"]
// 超时建议 ≥ 300s；写入 merchant：preview / summary / withdrawTop / pendingFrozen / withdrawRate
// trend 仅从按天落库轻量拼装，不再实时扫交易大表。
// 资金汇总逐机具聚合较慢：summary 单独调用，并把 callFunction 超时拉到接近阿里云上限。

async function callMerchant(action, data = {}) {
	const res = await uniCloud.callFunction({
		name: 'merchant',
		data: {
			action,
			data,
			uid: 'cron-admin-home-cache'
		},
		timeout: 118000
	});
	return res.result || res;
}

exports.main = async (event) => {
	const triggerHint = event?.Time || event?.triggerTime || event?.triggerName || 'manual';
	console.log('[admin-home-cache-cron] start', triggerHint);

	const summary = {
		preview: false,
		summary: false,
		withdrawTop: false,
		pendingFrozen: false,
		withdrawRate: false,
		trends: {}
	};

	try {
		const preview = await callMerchant('adminHomeCacheRefresh', {
			parts: ['preview']
		});
		summary.preview = !!(preview && preview.code === 0 && preview.data && preview.data.preview);
		if (!summary.preview) {
			console.error('[admin-home-cache-cron] preview fail', preview && preview.message);
		}

		const sum = await callMerchant('adminHomeCacheRefresh', {
			parts: ['summary']
		});
		summary.summary = !!(sum && sum.code === 0 && sum.data && sum.data.summary);
		if (!summary.summary) {
			console.error('[admin-home-cache-cron] summary fail', sum && sum.message);
		}

		const rest = await callMerchant('adminHomeCacheRefresh', {
			parts: ['withdrawTop', 'pendingFrozen']
		});
		summary.withdrawTop = !!(rest && rest.code === 0 && rest.data && rest.data.withdrawTop);
		summary.pendingFrozen = !!(rest && rest.code === 0 && rest.data && rest.data.pendingFrozen);
		if (!summary.withdrawTop || !summary.pendingFrozen) {
			console.error('[admin-home-cache-cron] withdrawTop/pendingFrozen fail', rest && rest.message);
		}

		const wr = await callMerchant('adminHomeCacheRefresh', {
			parts: ['withdrawRate']
		});
		summary.withdrawRate = !!(wr && wr.code === 0 && wr.data && wr.data.withdrawRate);
		if (!summary.withdrawRate) {
			console.error('[admin-home-cache-cron] withdrawRate fail', wr && wr.message);
		}

		const rangeTypes = ['week', 'month', '30d'];
		const tr = await callMerchant('adminHomeCacheRefresh', {
			parts: ['trend'],
			rangeTypes
		});
		for (const rangeType of rangeTypes) {
			const ok = !!(tr && tr.code === 0 && tr.data && tr.data.trends && tr.data.trends[rangeType]);
			summary.trends[rangeType] = ok;
			if (!ok) {
				console.error('[admin-home-cache-cron] trend fail', rangeType, tr && tr.message);
			}
		}

		const allTrendOk = rangeTypes.every((t) => summary.trends[t]);
		const ok =
			summary.preview &&
			summary.summary &&
			summary.withdrawTop &&
			summary.pendingFrozen &&
			summary.withdrawRate &&
			allTrendOk;
		return {
			code: ok ? 0 : 207,
			message: ok ? 'ok' : 'partial',
			data: summary
		};
	} catch (e) {
		console.error('[admin-home-cache-cron] failed', e);
		return { code: 500, message: e?.message || '首页缓存定时刷新失败', data: summary };
	}
};
