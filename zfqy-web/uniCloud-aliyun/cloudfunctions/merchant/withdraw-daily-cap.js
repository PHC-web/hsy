'use strict';

/**
 * 全平台日盘提现额度：
 * 总额度 = floor(max(月预算/工作日, 当日流水) × 万分比 / 10000)（向下取整到元）
 * 仅工作日校验；拦截点在用户 H5 财务管理确认收款。
 */

const USER_BUSY_MESSAGE = '当前提现通道繁忙，请稍后重试，建议在早上 9:00-12:00闲时提现';

function floorYuan(n) {
	const x = Number(n);
	if (!Number.isFinite(x) || x <= 0) return 0;
	return Math.floor(x);
}

function round2(n) {
	const x = Number(n);
	if (!Number.isFinite(x)) return 0;
	return Number(x.toFixed(2));
}

function normalizeDailyCapConfig(biz = {}) {
	const enabled =
		biz.withdrawDailyCapEnabled === true ||
		biz.withdrawDailyCapEnabled === '1' ||
		biz.withdrawDailyCapEnabled === 1;
	let monthlyTradeBudgetYuan = Number(
		biz.withdrawDailyCapMonthlyTradeBudgetYuan != null
			? biz.withdrawDailyCapMonthlyTradeBudgetYuan
			: 100000000
	);
	if (!Number.isFinite(monthlyTradeBudgetYuan) || monthlyTradeBudgetYuan < 0) {
		monthlyTradeBudgetYuan = 100000000;
	}
	monthlyTradeBudgetYuan = Math.min(1e12, monthlyTradeBudgetYuan);

	let workdaysPerMonth = Math.floor(
		Number(biz.withdrawDailyCapWorkdaysPerMonth != null ? biz.withdrawDailyCapWorkdaysPerMonth : 22)
	);
	if (!Number.isFinite(workdaysPerMonth) || workdaysPerMonth < 1) workdaysPerMonth = 22;
	workdaysPerMonth = Math.min(31, workdaysPerMonth);

	let ratePerWan = Number(
		biz.withdrawDailyCapRatePerWan != null ? biz.withdrawDailyCapRatePerWan : 6
	);
	if (!Number.isFinite(ratePerWan) || ratePerWan < 0) ratePerWan = 6;
	ratePerWan = Math.min(10000, ratePerWan);

	const baselineTradeYuan = workdaysPerMonth > 0 ? monthlyTradeBudgetYuan / workdaysPerMonth : 0;
	const baselineQuotaYuan = floorYuan((baselineTradeYuan * ratePerWan) / 10000);

	return {
		enabled,
		monthlyTradeBudgetYuan,
		workdaysPerMonth,
		ratePerWan,
		baselineTradeYuan: round2(baselineTradeYuan),
		baselineQuotaYuan
	};
}

function calcDailyCapYuan(dayTradeYuan, conf) {
	const trade = Math.max(0, Number(dayTradeYuan) || 0);
	const baseline = Math.max(0, Number(conf.baselineTradeYuan) || 0);
	const base = Math.max(trade, baseline);
	return floorYuan((base * Number(conf.ratePerWan || 0)) / 10000);
}

function isShanghaiWorkday(ts, shanghaiWeekdayAndMinuteOfDay) {
	const { weekday } = shanghaiWeekdayAndMinuteOfDay(ts);
	return weekday !== 0 && weekday !== 6;
}

/** 北京自然日 yyyymmdd 数字，便于区间比较 */
function shanghaiYmdNumber(ts, shanghaiYMD) {
	const { y, m, d } = shanghaiYMD(ts);
	return y * 10000 + m * 100 + d;
}

function parseYmdNumber(raw) {
	const s = String(raw || '').trim();
	if (!s) return 0;
	if (/^\d{8}$/.test(s)) return Number(s);
	const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
	if (!m) return 0;
	return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
}

function formatYmdNumber(n) {
	const x = Math.floor(Number(n) || 0);
	if (!(x >= 10000101)) return '';
	const y = Math.floor(x / 10000);
	const m = Math.floor((x % 10000) / 100);
	const d = x % 100;
	const p = (v) => String(v).padStart(2, '0');
	return `${y}-${p(m)}-${p(d)}`;
}

/**
 * 提现日盘白名单：仅豁免日盘限额。
 * permanent=true 或 endYmd=0 表示永久；按北京自然日，含结束日当天。
 */
function isWithdrawDailyCapWhitelisted(merchant, nowTs, shanghaiYMD) {
	if (!merchant || !merchant.withdraw_daily_cap_whitelist) return false;
	const today = shanghaiYmdNumber(nowTs, shanghaiYMD);
	const start = parseYmdNumber(merchant.withdraw_daily_cap_whitelist_start);
	const end = parseYmdNumber(merchant.withdraw_daily_cap_whitelist_end);
	const permanent =
		merchant.withdraw_daily_cap_whitelist_permanent === true ||
		merchant.withdraw_daily_cap_whitelist_permanent === 1 ||
		!end;
	if (start && today < start) return false;
	if (!permanent && end && today > end) return false;
	return true;
}

function buildAdminBlockDetail(snap) {
	const parts = [
		`日盘限额拦截`,
		`流水${round2(snap.dayTradeYuan)}`,
		`基准${round2(snap.baselineTradeYuan)}`,
		`总额度${snap.dailyCapYuan}`,
		`已用${round2(snap.usedYuan)}`,
		`本单${round2(snap.orderYuan)}`,
		`差额${round2(snap.shortfallYuan)}`
	];
	return parts.join('；');
}

function createWithdrawDailyCapApi(deps) {
	const {
		db,
		_,
		withdrawCollection,
		adminSumHomeTotalTradeBreakdown,
		buildCardRecordAlignedTradeBaseWhere,
		getBizSettings,
		shanghaiWeekdayAndMinuteOfDay,
		shanghaiYMD,
		chinaRangeMs,
		nowTs
	} = deps;

	async function sumTodayBoundTradeYuan(dayStart, dayEnd) {
		const cardBase = await buildCardRecordAlignedTradeBaseWhere(_);
		const timeExtras = [{ create_time: _.gte(dayStart) }, { create_time: _.lte(dayEnd) }];
		const pack = await adminSumHomeTotalTradeBreakdown(cardBase, timeExtras);
		return round2(pack && pack.totalAmount != null ? pack.totalAmount : 0);
	}

	/**
	 * 已用：仅「已真正占用日盘额度」的单。
	 * - 已到账 received
	 * - 或用户确认收款之后的微信态 PROCESSING / SUCCESS（钱已在走）
	 * 不含 WAIT_USER_CONFIRM / ACCEPTED 等「待用户确认」：拦截后单据不变、可重试，
	 * 不得占坑；额度释放后谁先确认成功算谁的。
	 * 按 create_time 落在当日；excludeId 排除本单避免重复。
	 */
	async function sumTodayUsedWithdrawYuan(dayStart, dayEnd, excludeId) {
		const $ = db.command.aggregate;
		const parts = [
			{ is_deleted: _.neq(true) },
			{ create_time: _.gte(dayStart) },
			{ create_time: _.lte(dayEnd) },
			{ arrival_status: _.nin(['returned', 'expired']) },
			_.or([{ audit_status: _.exists(false) }, { audit_status: _.nin(['pending', 'rejected']) }]),
			_.or([
				{ arrival_status: 'received' },
				{ transfer_state: _.in(['SUCCESS', 'PROCESSING']) }
			])
		];
		if (excludeId) parts.push({ _id: _.neq(excludeId) });
		try {
			const agg = await withdrawCollection
				.aggregate()
				.match(_.and(parts))
				.group({ _id: null, total: $.sum('$payable') })
				.end();
			return round2(((((agg || {}).data || [])[0] || {}).total || 0));
		} catch (e) {
			console.error('sumTodayUsedWithdrawYuan', e);
			return 0;
		}
	}

	async function evaluateConfirmGate(merchant, withdrawRow, options = {}) {
		const now = options.now != null ? Number(options.now) : nowTs();
		const biz = options.biz || (await getBizSettings());
		const conf = normalizeDailyCapConfig(biz);

		const skipBase = {
			blocked: false,
			userMessage: USER_BUSY_MESSAGE,
			conf
		};

		if (!conf.enabled) {
			return { ...skipBase, reason: 'disabled' };
		}
		if (!isShanghaiWorkday(now, shanghaiWeekdayAndMinuteOfDay)) {
			return { ...skipBase, reason: 'non_workday' };
		}
		if (isWithdrawDailyCapWhitelisted(merchant, now, shanghaiYMD)) {
			return { ...skipBase, reason: 'whitelist' };
		}

		const dayRange = chinaRangeMs('day', now);
		const dayTradeYuan = await sumTodayBoundTradeYuan(dayRange.start, dayRange.end);
		const dailyCapYuan = calcDailyCapYuan(dayTradeYuan, conf);
		const usedYuan = await sumTodayUsedWithdrawYuan(
			dayRange.start,
			dayRange.end,
			withdrawRow && withdrawRow._id
		);
		const orderYuan = round2(
			withdrawRow && withdrawRow.payable != null ? withdrawRow.payable : withdrawRow && withdrawRow.amount
		);
		const needTotal = round2(usedYuan + orderYuan);
		const shortfallYuan = round2(Math.max(0, needTotal - dailyCapYuan));
		const snap = {
			dayTradeYuan,
			baselineTradeYuan: conf.baselineTradeYuan,
			baselineQuotaYuan: conf.baselineQuotaYuan,
			dailyCapYuan,
			usedYuan,
			orderYuan,
			needTotal,
			shortfallYuan,
			ratePerWan: conf.ratePerWan,
			workdaysPerMonth: conf.workdaysPerMonth,
			monthlyTradeBudgetYuan: conf.monthlyTradeBudgetYuan
		};

		if (needTotal > dailyCapYuan) {
			return {
				blocked: true,
				reason: 'cap_exceeded',
				userMessage: USER_BUSY_MESSAGE,
				adminDetail: buildAdminBlockDetail(snap),
				conf,
				snap
			};
		}
		return {
			blocked: false,
			reason: 'ok',
			userMessage: USER_BUSY_MESSAGE,
			conf,
			snap
		};
	}

	return {
		USER_BUSY_MESSAGE,
		normalizeDailyCapConfig,
		calcDailyCapYuan,
		isWithdrawDailyCapWhitelisted,
		parseYmdNumber,
		formatYmdNumber,
		buildAdminBlockDetail,
		evaluateConfirmGate,
		sumTodayBoundTradeYuan,
		sumTodayUsedWithdrawYuan
	};
}

module.exports = {
	USER_BUSY_MESSAGE,
	normalizeDailyCapConfig,
	calcDailyCapYuan,
	floorYuan,
	isWithdrawDailyCapWhitelisted,
	parseYmdNumber,
	formatYmdNumber,
	buildAdminBlockDetail,
	createWithdrawDailyCapApi
};
