/**
 * 登录周 / 月度优化白名单自动清除
 * 每天北京时间 03:00 检查一次：未登录已满「连续未登录天数」（默认 3，可配置）的商户，移出对应白名单。
 */
'use strict';

exports.main = async () => {
	const res = await uniCloud.callFunction({
		name: 'points-optimize-admin',
		data: {
			action: 'pointsOptimizeWhitelistAutoClear',
			params: {}
		},
		timeout: 110000
	});
	const body = (res && res.result) || {};
	if (body.code !== 0) {
		return {
			code: body.code || 500,
			message: body.message || '白名单自动清除失败',
			data: body.data || null
		};
	}
	return { code: 0, message: body.message || 'ok', data: body.data || {} };
};
