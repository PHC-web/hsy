<template>
	<view class="fix-top-window">
		<view class="uni-header">
			<uni-stat-breadcrumb class="uni-stat-breadcrumb-on-phone" />
		</view>
		<view class="uni-container">
			<view class="page-toolbar">
				<view class="toolbar-copy">
					<view class="hint" v-if="activeTab === 'overview'">
						仅统计「首次绑定机具满 5 天」且「总流水 &gt; 1000」的商户。登录统计使用商户最近登录时间；提现统计使用画像汇总表的已提现到账金额，每天北京时间 17:00 刷新。
					</view>
					<view class="hint" v-else>
						仅统计「首次绑定机具满 5 天」且「总流水 &gt; 1000」的商户。数据来自汇总表，每天北京时间 17:00 自动刷新；列表按索引排序/检索。提现率单位：元/万。
						平均登录间隔：按登录自然日去重后，只统计相邻两次登录之间的间隔，不含最后一次登录到今天。不足两个登录日时显示「-」。点击行可打开详情画像。
					</view>
					<view v-if="taskHint" class="hint">{{ taskHint }}</view>
				</view>
				<view class="toolbar-actions">
					<button size="mini" :disabled="loading || overviewLoading || refreshing" @click="refreshCurrentTab">刷新</button>
					<button size="mini" type="warn" :loading="refreshing" @click="runRefresh">立即重算画像</button>
				</view>
			</view>
			<view class="tab-bar">
				<text
					:class="['tab-item', activeTab === 'overview' ? 'tab-active' : '']"
					@click="switchTab('overview')"
				>总览</text>
				<text
					:class="['tab-item', activeTab === 'detail' ? 'tab-active' : '']"
					@click="switchTab('detail')"
				>详细画像</text>
			</view>
			<view v-if="activeTab === 'overview'" class="overview-wrap">
				<view v-if="overviewLoading && !(overview.loginItems && overview.loginItems.length)" class="overview-empty">统计加载中…</view>
				<view v-else-if="!(overview.loginItems && overview.loginItems.length)" class="overview-empty">暂无总览数据</view>
				<template v-else>
					<view class="kpi-row">
						<view class="kpi-card">
							<view class="kpi-label">画像商户</view>
							<view class="kpi-value">{{ overview.loginTotal || 0 }}</view>
							<view class="kpi-sub">统计日 {{ overview.todayYmd || '-' }}</view>
						</view>
						<view class="kpi-card kpi-card--blue">
							<view class="kpi-label">已提现会员</view>
							<view class="kpi-value">{{ withdrawActiveCount }}</view>
							<view class="kpi-sub">会员人数 {{ overview.memberWithdrawTotal || 0 }} 人</view>
						</view>
					</view>

					<view class="overview-card">
						<view class="overview-head">
							<view class="overview-title">登录情况</view>
							<view class="hint">按最近登录自然日统计，占比以画像商户总数为分母</view>
						</view>
						<view v-if="loginExclusiveItems.length" class="login-stack" :title="'登录构成'">
							<view
								v-for="item in loginExclusiveItems"
								:key="'stack-' + item.key"
								:class="['login-stack-seg', 'tone-' + item.key]"
								:style="{ width: barWidth(item.ratio) }"
							/>
						</view>
						<view v-if="loginExclusiveItems.length" class="login-legend">
							<text v-for="item in loginExclusiveItems" :key="'lg-' + item.key" class="login-legend-item">
								<text :class="['legend-dot', 'tone-' + item.key]" />{{ item.label }}
							</text>
						</view>
						<view class="login-grid">
							<view
								v-for="item in loginExclusiveItems"
								:key="item.key"
								:class="['login-tile', 'tone-' + item.key]"
							>
								<view class="login-tile-label">{{ item.label }}</view>
								<view class="login-tile-value">{{ item.count }}<text class="login-tile-unit">人</text></view>
								<view class="login-tile-ratio">{{ ratioText(item.ratio) }}</view>
								<view class="login-tile-hint">{{ item.hint }}</view>
							</view>
						</view>
						<view v-if="!overviewLoading && !loginExclusiveItems.length" class="overview-empty">暂无登录统计</view>
					</view>

					<view class="overview-card">
						<view class="overview-head">
							<view class="overview-title">提现分布</view>
							<view class="hint">不含普通会员，按已提现到账金额分档</view>
						</view>
						<view class="withdraw-split">
							<view class="withdraw-split-item">
								<view class="withdraw-split-label">有提现</view>
								<view class="withdraw-split-value">{{ withdrawActiveCount }}</view>
								<view class="withdraw-split-sub">{{ ratioText(withdrawActiveRatio) }}</view>
							</view>
							<view class="withdraw-split-item withdraw-split-item--muted">
								<view class="withdraw-split-label">提现 0</view>
								<view class="withdraw-split-value">{{ withdrawZeroCount }}</view>
								<view class="withdraw-split-sub">{{ ratioText(withdrawZeroRatio) }}</view>
							</view>
						</view>
						<view class="bar-list">
							<view v-for="item in overview.withdrawItems" :key="item.key" class="bar-row">
								<text class="bar-label">{{ item.label }}</text>
								<view class="bar-track">
									<view
										:class="['bar-fill', item.key === '0' ? 'bar-fill--muted' : '']"
										:style="{ width: barWidth(item.ratio, item.count) }"
									/>
								</view>
								<text class="bar-count">{{ item.count }}</text>
								<text class="bar-ratio">{{ ratioText(item.ratio) }}</text>
							</view>
						</view>
						<view v-if="overviewLoading" class="overview-empty">统计加载中…</view>
						<view v-else-if="!(overview.withdrawItems && overview.withdrawItems.length)" class="overview-empty">暂无提现统计</view>
					</view>
				</template>
			</view>
			<view v-if="activeTab === 'detail'" class="table-container-wrapper admin-table-slot">
				<view class="table-container">
					<uni-table border stripe :loading="loading" empty-text="暂无画像数据，请先点「立即重算画像」或等夜间任务">
						<uni-tr>
							<uni-th align="center" width="56">头像</uni-th>
							<uni-th
								align="center"
								width="120"
								filter-type="search"
								@filter-change="headerFilterChange($event, 'wxNickname')"
							>商户名</uni-th>
							<uni-th
								align="center"
								width="140"
								filter-type="search"
								@filter-change="headerFilterChange($event, 'deviceId')"
							>机具号</uni-th>
							<uni-th align="center" width="90">会员级别</uni-th>
							<uni-th
								align="center"
								width="90"
								sortable
								@sort-change="onSortChange($event, 'withdrawn')"
							>已提现</uni-th>
							<uni-th
								align="center"
								width="90"
								sortable
								@sort-change="onSortChange($event, 'pending')"
							>待提现</uni-th>
							<uni-th align="center" width="90">冻结金额</uni-th>
							<uni-th align="center" width="100">本月待解锁</uni-th>
							<uni-th align="center" width="100">待返还积分</uni-th>
							<uni-th
								align="center"
								width="100"
								sortable
								@sort-change="onSortChange($event, 'tradeTotal')"
							>流水总额</uni-th>
							<uni-th
								align="center"
								width="110"
								sortable
								@sort-change="onSortChange($event, 'rateCurrent')"
							>当前提现率</uni-th>
							<uni-th
								align="center"
								width="110"
								sortable
								@sort-change="onSortChange($event, 'rateExpected')"
							>预计提现率</uni-th>
							<uni-th align="center" width="140">上一次登录</uni-th>
							<uni-th align="center" width="110">平均登录间隔</uni-th>
							<uni-th align="center" width="88">详情</uni-th>
						</uni-tr>
						<uni-tr
							v-for="item in list"
							:key="item.userId || item.id"
							class="row-clickable"
							@click.native="openDetail(item)"
						>
							<uni-td align="center">
								<image
									class="avatar"
									:src="item.avatar || defaultAvatar"
									mode="aspectFill"
									@click.stop="previewImg(item.avatar || defaultAvatar)"
								/>
							</uni-td>
							<uni-td align="center">
								<view class="cell-multiline">{{ item.name || '-' }}</view>
							</uni-td>
							<uni-td align="center">
								<view class="cell-multiline tiny">{{ item.deviceIds || '-' }}</view>
							</uni-td>
							<uni-td align="center">{{ item.membershipLevel || '普通会员' }}</uni-td>
							<uni-td align="center" class="money">{{ money(item.withdrawn) }}</uni-td>
							<uni-td align="center" class="money">{{ money(item.pendingWithdraw) }}</uni-td>
							<uni-td align="center" class="money">{{ money(item.frozenAmount) }}</uni-td>
							<uni-td align="center" class="money">{{ money(item.monthUnlockAmount) }}</uni-td>
							<uni-td align="center" class="money">{{ money(item.deferredUnlockAmount) }}</uni-td>
							<uni-td align="center" class="money">{{ money(item.tradeTotal) }}</uni-td>
							<uni-td align="center">{{ rateText(item.rateCurrent) }}</uni-td>
							<uni-td align="center">{{ rateText(item.rateExpected) }}</uni-td>
							<uni-td align="center" class="tiny">{{ item.loginTime || '-' }}</uni-td>
							<uni-td align="center">{{ intervalText(item.loginAvgIntervalDays) }}</uni-td>
							<uni-td align="center">
								<button class="detail-btn" size="mini" type="primary" @click.stop="openDetail(item)">查看</button>
							</uni-td>
						</uni-tr>
					</uni-table>
				</view>
			</view>
			<view v-if="activeTab === 'detail'" class="uni-pagination-box">
				<uni-pagination
					show-icon
					show-page-size
					:page-size="pageInfo.pageSize"
					:page-size-range="pageSizeRange"
					v-model="pageInfo.currentPage"
					:total="pageInfo.total"
					@change="onPageChanged"
					@pageSizeChange="onPageSizeChange"
				/>
			</view>
		</view>

		<uni-popup ref="detailPopup" type="center" :is-mask-click="true" @change="onDetailPopupChange">
			<view class="detail-panel">
				<view class="detail-head">
					<view class="detail-title">
						<image class="avatar lg" :src="(detail && detail.merchant && detail.merchant.avatar) || defaultAvatar" mode="aspectFill" />
						<view>
							<view class="name">{{ (detail && detail.merchant && detail.merchant.name) || '-' }}</view>
							<view class="sub">
								{{ (detail && detail.merchant && detail.merchant.membershipLevel) || '普通会员' }}
								· {{ (detail && detail.merchant && detail.merchant.deviceIds) || '-' }}
							</view>
						</view>
					</view>
					<button size="mini" @click="closeDetail">关闭</button>
				</view>
				<view v-if="detailLoading" class="detail-loading">加载中…</view>
				<template v-else-if="detail">
					<view class="stat-row">
						<view class="stat-card">
							<view class="label">平均提现金额</view>
							<view class="value">{{ money(detail.stats.avgWithdrawAmount) }}</view>
						</view>
						<view class="stat-card">
							<view class="label">平均每笔流水</view>
							<view class="value">{{ money(detail.stats.avgTradeAmount) }}</view>
						</view>
						<view class="stat-card">
							<view class="label">流水金额中位数</view>
							<view class="value">{{ money(detail.stats.medianTradeAmount) }}</view>
						</view>
					</view>
					<view class="chart-grid">
						<view class="chart-box">
							<view class="chart-title">每日流水（近 30 天）</view>
							<view :id="chartIds.flow" class="chart-el" />
						</view>
						<view class="chart-box">
							<view class="chart-title">流水类型构成（支付渠道）</view>
							<view :id="chartIds.pie" class="chart-el" />
						</view>
						<view class="chart-box wide">
							<view class="chart-title">近 6 个月提现 / 流失积分</view>
							<view :id="chartIds.month" class="chart-el" />
						</view>
						<view class="chart-box wide">
							<view class="chart-title">每日登录次数（近 30 天）</view>
							<view :id="chartIds.login" class="chart-el" />
						</view>
					</view>
				</template>
			</view>
		</uni-popup>
	</view>
</template>

<script>
const DEFAULT_AVATAR =
	'data:image/svg+xml;utf8,' +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect fill="#e5e7eb" width="64" height="64"/><circle cx="32" cy="24" r="12" fill="#9ca3af"/><ellipse cx="32" cy="56" rx="20" ry="14" fill="#9ca3af"/></svg>'
	);

export default {
	data() {
		return {
			loading: false,
			overviewLoading: false,
			refreshing: false,
			activeTab: 'overview',
			overview: {
				todayYmd: '',
				loginTotal: 0,
				memberWithdrawTotal: 0,
				loginItems: [],
				withdrawItems: []
			},
			defaultAvatar: DEFAULT_AVATAR,
			list: [],
			pageInfo: { currentPage: 1, pageSize: 20, total: 0 },
			pageSizeRange: [20, 50, 100],
			searchForm: {
				wxNickname: '',
				deviceId: '',
				sortField: '',
				sortOrder: ''
			},
			taskHint: '',
			detailLoading: false,
			detail: null,
			echartsReady: false,
			echartsInstances: [],
			chartIds: {
				flow: 'profile-chart-flow',
				pie: 'profile-chart-pie',
				month: 'profile-chart-month',
				login: 'profile-chart-login'
			}
		};
	},
	computed: {
		loginExclusiveItems() {
			return (this.overview.loginItems || []).filter((item) => item && item.key);
		},
		withdrawZeroItem() {
			return (this.overview.withdrawItems || []).find((item) => item && item.key === '0') || null;
		},
		withdrawZeroCount() {
			return Number((this.withdrawZeroItem && this.withdrawZeroItem.count) || 0);
		},
		withdrawZeroRatio() {
			return Number((this.withdrawZeroItem && this.withdrawZeroItem.ratio) || 0);
		},
		withdrawActiveCount() {
			return Math.max(0, Number(this.overview.memberWithdrawTotal || 0) - this.withdrawZeroCount);
		},
		withdrawActiveRatio() {
			const total = Number(this.overview.memberWithdrawTotal || 0);
			if (!(total > 0)) return 0;
			return Math.round((this.withdrawActiveCount / total) * 10000) / 100;
		}
	},
	mounted() {
		this.loadOverview();
	},
	beforeDestroy() {
		this.disposeEcharts();
	},
	methods: {
		money(v) {
			const n = Number(v);
			if (!Number.isFinite(n)) return '0.00';
			return n.toFixed(2);
		},
		rateText(v) {
			const n = Number(v);
			if (!Number.isFinite(n)) return '-';
			return `${n.toFixed(2)} 元/万`;
		},
		intervalText(v) {
			if (v == null || v === '') return '-';
			const n = Number(v);
			if (!Number.isFinite(n)) return '-';
			if (n === 0) return '0 天';
			return `${Number(n.toFixed(1))} 天`;
		},
		ratioText(v) {
			const n = Number(v);
			if (!Number.isFinite(n)) return '0.00%';
			return `${n.toFixed(2)}%`;
		},
		barWidth(ratio, count) {
			const n = Number(ratio);
			if (Number(count) > 0 && (!(n > 0) || n < 1.2)) return '1.2%';
			if (!Number.isFinite(n) || n <= 0) return '0%';
			return `${Math.min(100, n)}%`;
		},
		switchTab(tab) {
			const next = tab === 'detail' ? 'detail' : 'overview';
			if (this.activeTab === next) return;
			this.activeTab = next;
			if (next === 'overview') this.loadOverview();
			else this.loadList();
		},
		refreshCurrentTab() {
			if (this.activeTab === 'overview') return this.loadOverview();
			return this.loadList();
		},
		async loadOverview() {
			this.overviewLoading = true;
			try {
				const res = await this.$request('merchantProfileOverview', {}, { functionName: 'merchant' });
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '总览加载失败', icon: 'none' });
					return;
				}
				const d = res.data || {};
				this.overview = {
					todayYmd: d.todayYmd || '',
					loginTotal: Number(d.loginTotal || 0),
					memberWithdrawTotal: Number(d.memberWithdrawTotal || 0),
					loginItems: Array.isArray(d.loginItems) ? d.loginItems : [],
					withdrawItems: Array.isArray(d.withdrawItems) ? d.withdrawItems : []
				};
			} catch (e) {
				uni.showToast({ title: '总览加载失败', icon: 'none' });
			} finally {
				this.overviewLoading = false;
			}
		},
		previewImg(src) {
			if (!src) return;
			uni.previewImage({ urls: [src] });
		},
		headerFilterChange(e, field) {
			const { filterType, filter } = e || {};
			if (filterType !== 'search') return;
			const val = String(filter == null ? '' : filter).trim().slice(0, 50);
			if (field === 'wxNickname') this.searchForm.wxNickname = val;
			if (field === 'deviceId') this.searchForm.deviceId = val;
			this.pageInfo.currentPage = 1;
			this.loadList();
		},
		onSortChange(e, field) {
			const order = e && e.order;
			if (order === 'ascending') {
				this.searchForm.sortField = field;
				this.searchForm.sortOrder = 'asc';
			} else if (order === 'descending') {
				this.searchForm.sortField = field;
				this.searchForm.sortOrder = 'desc';
			} else {
				this.searchForm.sortField = '';
				this.searchForm.sortOrder = '';
			}
			this.pageInfo.currentPage = 1;
			this.loadList();
		},
		onPageChanged() {
			this.loadList();
		},
		onPageSizeChange(e) {
			const size = Number((e && (e.value || e.pageSize)) || this.pageInfo.pageSize) || 20;
			this.pageInfo.pageSize = size;
			this.pageInfo.currentPage = 1;
			this.loadList();
		},
		async loadList() {
			this.loading = true;
			try {
				const res = await this.$request(
					'merchantProfileList',
					{
						page: this.pageInfo.currentPage,
						pageSize: this.pageInfo.pageSize,
						wxNickname: this.searchForm.wxNickname || undefined,
						deviceId: this.searchForm.deviceId || undefined,
						sortField: this.searchForm.sortField || undefined,
						sortOrder: this.searchForm.sortOrder || undefined
					},
					{ functionName: 'merchant' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '加载失败', icon: 'none' });
					return;
				}
				this.list = (res.data && res.data.list) || [];
				this.pageInfo.total = Number((res.data && res.data.total) || 0);
			} finally {
				this.loading = false;
			}
		},
		confirmRun(content) {
			return new Promise((resolve) => {
				uni.showModal({
					title: '确认',
					content,
					success: (r) => resolve(!!r.confirm)
				});
			});
		},
		async runRefresh() {
			const ok = await this.confirmRun(
				'将分批重算全部商户画像（可能较久）。确定开始？'
			);
			if (!ok) return;
			this.refreshing = true;
			this.taskHint = '重算中…';
			let batchId = '';
			let guard = 0;
			try {
				for (;;) {
					guard += 1;
					if (guard > 8000) break;
					const res = await this.$request(
						'merchantProfileRefreshRun',
						{ batchId: batchId || undefined, chunkSize: 25 },
						{ functionName: 'merchant' }
					);
					if (res.code !== 0) {
						uni.showToast({ title: res.message || '重算失败', icon: 'none' });
						break;
					}
					const d = res.data || {};
					batchId = d.batchId || batchId;
					this.taskHint = `已扫描 ${d.scanned || 0}，已写入 ${d.upgraded || 0}` +
						(d.failed ? `，失败 ${d.failed}` : '');
					if (d.done) {
						uni.showToast({ title: '画像重算完成', icon: 'success' });
						break;
					}
				}
				if (this.activeTab === 'overview') await this.loadOverview();
				else await this.loadList();
			} finally {
				this.refreshing = false;
			}
		},
		async openDetail(item) {
			const uid = (item && (item.userId || item.id)) || '';
			if (!uid) return;
			this.detail = null;
			this.detailLoading = true;
			this.disposeEcharts();
			if (this.$refs.detailPopup) this.$refs.detailPopup.open();
			try {
				const res = await this.$request(
					'merchantProfileDetail',
					{ merchantUserId: uid },
					{ functionName: 'merchant' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '详情加载失败', icon: 'none' });
					this.closeDetail();
					return;
				}
				this.detail = res.data || null;
				this.$nextTick(() => {
					setTimeout(() => this.renderDetailCharts(), 80);
				});
			} finally {
				this.detailLoading = false;
			}
		},
		closeDetail() {
			if (this.$refs.detailPopup) this.$refs.detailPopup.close();
			this.disposeEcharts();
			this.detail = null;
		},
		onDetailPopupChange(e) {
			if (e && e.show === false) {
				this.disposeEcharts();
			}
		},
		async ensureEchartsReady() {
			// #ifndef H5
			return false;
			// #endif
			// #ifdef H5
			if (this.echartsReady && window && window.echarts) return true;
			if (typeof window === 'undefined') return false;
			if (window.echarts) {
				this.echartsReady = true;
				return true;
			}
			const baseUrl =
				typeof process !== 'undefined' && process.env && process.env.BASE_URL
					? process.env.BASE_URL
					: '/';
			const origin = window.location.origin || '';
			const candidates = [
				`${origin}${baseUrl}uni_modules/qiun-data-charts/static/h5/echarts.min.js`,
				`${origin}/uni_modules/qiun-data-charts/static/h5/echarts.min.js`
			];
			for (const src of candidates) {
				try {
					await new Promise((resolve, reject) => {
						const old = document.getElementById('profile-echarts-loader');
						if (old && old.parentNode) old.parentNode.removeChild(old);
						const script = document.createElement('script');
						script.id = 'profile-echarts-loader';
						script.src = src;
						script.async = true;
						script.onload = resolve;
						script.onerror = reject;
						document.head.appendChild(script);
					});
					if (window.echarts) break;
				} catch (e) {}
			}
			this.echartsReady = !!(window && window.echarts);
			return this.echartsReady;
			// #endif
		},
		disposeEcharts() {
			(this.echartsInstances || []).forEach((ins) => {
				try {
					ins && ins.dispose && ins.dispose();
				} catch (e) {}
			});
			this.echartsInstances = [];
		},
		shortDayLabel(ymd) {
			const s = String(ymd || '');
			return s.length >= 10 ? s.slice(5) : s;
		},
		async renderDetailCharts() {
			if (!this.detail) return;
			const ok = await this.ensureEchartsReady();
			if (!ok || !window.echarts) {
				uni.showToast({ title: '图表库未加载', icon: 'none' });
				return;
			}
			this.disposeEcharts();
			const d = this.detail;
			const mount = (id, option) => {
				const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
				if (!el) return;
				const ins = window.echarts.init(el);
				ins.setOption(option);
				this.echartsInstances.push(ins);
			};
			const flowCats = (d.dailyFlow && d.dailyFlow.categories) || [];
			const flowVals = (d.dailyFlow && d.dailyFlow.values) || [];
			const axisTip = {
				trigger: 'axis',
				appendToBody: true,
				confine: false,
				extraCssText: 'z-index:10000;pointer-events:none;'
			};
			mount(this.chartIds.flow, {
				tooltip: {
					...axisTip,
					formatter: (params) => {
						const p = Array.isArray(params) ? params[0] : params;
						if (!p) return '';
						const idx = Number(p.dataIndex);
						const full = flowCats[idx] || p.name || '';
						const val = Number(p.value);
						const n = Number.isFinite(val) ? val.toFixed(2) : '0.00';
						return `${full}<br/>流水：${n}`;
					}
				},
				grid: { left: 52, right: 28, top: 28, bottom: 44, containLabel: false },
				xAxis: {
					type: 'category',
					boundaryGap: true,
					data: flowCats.map((x) => this.shortDayLabel(x)),
					axisLabel: { fontSize: 10, rotate: 40, hideOverlap: true }
				},
				yAxis: { type: 'value', scale: true, splitNumber: 5 },
				series: [
					{
						type: 'bar',
						data: flowVals,
						itemStyle: { color: '#3b82f6' },
						barMaxWidth: 12
					}
				]
			});
			const pieData = (d.channelPie || []).map((x) => ({ name: x.name, value: x.value }));
			mount(this.chartIds.pie, {
				tooltip: {
					trigger: 'item',
					appendToBody: true,
					formatter: '{b}: {c} ({d}%)',
					extraCssText: 'z-index:10000;pointer-events:none;'
				},
				legend: { type: 'scroll', bottom: 0, textStyle: { fontSize: 11 } },
				series: [
					{
						type: 'pie',
						radius: ['34%', '62%'],
						center: ['50%', '44%'],
						data: pieData.length ? pieData : [{ name: '暂无', value: 0 }],
						label: { fontSize: 11 }
					}
				]
			});
			const monthCats = (d.monthly && d.monthly.categories) || [];
			const withdrawVals = (d.monthly && d.monthly.withdrawValues) || [];
			const lostVals = (d.monthly && d.monthly.lostPointsValues) || [];
			mount(this.chartIds.month, {
				tooltip: axisTip,
				legend: { data: ['提现金额', '流失积分'], top: 0 },
				grid: { left: 48, right: 48, top: 36, bottom: 28 },
				xAxis: { type: 'category', data: monthCats },
				yAxis: [
					{ type: 'value', name: '提现', scale: true, min: 0 },
					{ type: 'value', name: '流失', scale: true, min: 0 }
				],
				series: [
					{
						name: '提现金额',
						type: 'bar',
						data: withdrawVals,
						itemStyle: { color: '#10b981' },
						barMaxWidth: 22
					},
					{
						name: '流失积分',
						type: 'line',
						yAxisIndex: 1,
						data: lostVals,
						smooth: true,
						itemStyle: { color: '#f59e0b' }
					}
				]
			});
			const loginCats = (d.dailyLogin && d.dailyLogin.categories) || [];
			const loginVals = (d.dailyLogin && d.dailyLogin.values) || [];
			mount(this.chartIds.login, {
				tooltip: {
					...axisTip,
					formatter: (params) => {
						const p = Array.isArray(params) ? params[0] : params;
						if (!p) return '';
						const idx = Number(p.dataIndex);
						const full = loginCats[idx] || p.name || '';
						return `${full}<br/>登录：${p.value || 0} 次`;
					}
				},
				grid: { left: 40, right: 28, top: 28, bottom: 44 },
				xAxis: {
					type: 'category',
					data: loginCats.map((x) => this.shortDayLabel(x)),
					axisLabel: { fontSize: 10, rotate: 40, hideOverlap: true }
				},
				yAxis: { type: 'value', minInterval: 1, min: 0 },
				series: [
					{
						type: 'line',
						data: loginVals,
						smooth: true,
						areaStyle: { color: 'rgba(99,102,241,0.15)' },
						itemStyle: { color: '#6366f1' }
					}
				]
			});
			if (typeof window !== 'undefined' && !this._profileChartResizeBound) {
				this._profileChartResizeBound = () => {
					(this.echartsInstances || []).forEach((ins) => {
						try {
							ins && ins.resize && ins.resize();
						} catch (e) {}
					});
				};
				window.addEventListener('resize', this._profileChartResizeBound);
			}
		}
	}
};
</script>

<style scoped>
.page-toolbar {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: 16px;
	margin-bottom: 12px;
}
.tab-bar {
	display: flex;
	gap: 8px;
	margin-bottom: 12px;
}
.tab-item {
	padding: 6px 14px;
	border-radius: 6px;
	background: #f4f4f5;
	color: #606266;
	font-size: 13px;
	cursor: pointer;
}
.tab-item.tab-active {
	background: #2979ff;
	color: #fff;
}
.overview-wrap {
	display: flex;
	flex-direction: column;
	gap: 14px;
}
.kpi-row {
	display: flex;
	flex-wrap: wrap;
	gap: 10px;
}
.kpi-card {
	flex: 1 1 160px;
	background: #fff;
	border: 1px solid #eef2f7;
	border-radius: 10px;
	padding: 12px 14px;
	border-top: 3px solid #94a3b8;
}
.kpi-card--green { border-top-color: #16a34a; }
.kpi-card--amber { border-top-color: #d97706; }
.kpi-card--blue { border-top-color: #2979ff; }
.kpi-label {
	font-size: 12px;
	color: #909399;
}
.kpi-value {
	margin-top: 4px;
	font-size: 24px;
	font-weight: 650;
	color: #303133;
	font-variant-numeric: tabular-nums;
	line-height: 1.2;
}
.kpi-sub {
	margin-top: 4px;
	font-size: 12px;
	color: #606266;
}
.overview-card {
	border: 1px solid #eef2f7;
	border-radius: 10px;
	padding: 14px 16px 12px;
	background: #fff;
}
.overview-head {
	margin-bottom: 12px;
}
.overview-title {
	font-size: 15px;
	font-weight: 600;
	color: #303133;
	margin-bottom: 4px;
}
.login-stack {
	display: flex;
	height: 12px;
	border-radius: 999px;
	overflow: hidden;
	background: #f2f3f5;
}
.login-stack-seg {
	height: 100%;
	min-width: 0;
}
.login-legend {
	display: flex;
	flex-wrap: wrap;
	gap: 10px 14px;
	margin: 8px 0 12px;
}
.login-legend-item {
	display: flex;
	align-items: center;
	gap: 6px;
	font-size: 12px;
	color: #606266;
}
.legend-dot {
	width: 8px;
	height: 8px;
	border-radius: 50%;
	display: inline-block;
}
.login-grid {
	display: flex;
	flex-wrap: wrap;
	gap: 10px;
}
.login-tile {
	flex: 1 1 180px;
	border-radius: 8px;
	padding: 12px;
	background: #f8fafc;
	border: 1px solid #eef2f7;
}
.login-tile-label {
	font-size: 13px;
	color: #606266;
}
.login-tile-value {
	margin-top: 6px;
	font-size: 22px;
	font-weight: 650;
	color: #303133;
	font-variant-numeric: tabular-nums;
}
.login-tile-unit {
	margin-left: 2px;
	font-size: 12px;
	font-weight: 400;
	color: #909399;
}
.login-tile-ratio {
	margin-top: 2px;
	font-size: 13px;
	color: #2979ff;
	font-variant-numeric: tabular-nums;
}
.login-tile-hint {
	margin-top: 6px;
	font-size: 12px;
	color: #909399;
	line-height: 1.4;
}
.legend-dot.tone-daily,
.login-stack-seg.tone-daily { background: #16a34a; }
.legend-dot.tone-d2_3,
.login-stack-seg.tone-d2_3 { background: #2979ff; }
.legend-dot.tone-d4_7,
.login-stack-seg.tone-d4_7 { background: #d97706; }
.legend-dot.tone-d7plus,
.login-stack-seg.tone-d7plus { background: #e11d48; }
.legend-dot.tone-monthPlus,
.login-stack-seg.tone-monthPlus { background: #64748b; }
.login-tile.tone-daily { background: #f0fdf4; border-color: #dcfce7; }
.login-tile.tone-d2_3 { background: #eff6ff; border-color: #dbeafe; }
.login-tile.tone-d4_7 { background: #fffbeb; border-color: #fde68a; }
.login-tile.tone-d7plus { background: #fff1f2; border-color: #fecdd3; }
.login-tile.tone-monthPlus { background: #f8fafc; border-color: #e2e8f0; }
.withdraw-split {
	display: flex;
	gap: 10px;
	margin-bottom: 12px;
}
.withdraw-split-item {
	flex: 1;
	border-radius: 8px;
	padding: 10px 12px;
	background: #eff6ff;
	border: 1px solid #dbeafe;
}
.withdraw-split-item--muted {
	background: #f8fafc;
	border-color: #eef2f7;
}
.withdraw-split-label {
	font-size: 12px;
	color: #909399;
}
.withdraw-split-value {
	margin-top: 4px;
	font-size: 22px;
	font-weight: 650;
	color: #303133;
	font-variant-numeric: tabular-nums;
}
.withdraw-split-sub {
	margin-top: 2px;
	font-size: 12px;
	color: #606266;
}
.bar-list {
	display: flex;
	flex-direction: column;
	gap: 8px;
}
.bar-row {
	display: flex;
	align-items: center;
	gap: 10px;
}
.bar-label {
	flex: 0 0 132px;
	font-size: 12px;
	color: #606266;
}
.bar-track {
	flex: 1;
	height: 10px;
	border-radius: 999px;
	background: #f2f3f5;
	overflow: hidden;
}
.bar-fill {
	height: 100%;
	border-radius: 999px;
	background: #2979ff;
}
.bar-fill--muted {
	background: #94a3b8;
}
.bar-count,
.bar-ratio {
	flex: 0 0 64px;
	text-align: right;
	font-size: 12px;
	color: #303133;
	font-variant-numeric: tabular-nums;
}
.bar-ratio {
	flex-basis: 68px;
	color: #606266;
}
.overview-empty {
	padding: 18px 0;
	text-align: center;
	color: #909399;
	font-size: 13px;
}
.toolbar-copy {
	flex: 1;
	min-width: 0;
}
.toolbar-actions {
	display: flex;
	align-items: center;
	gap: 8px;
	flex-shrink: 0;
	padding-top: 2px;
}
.toolbar-actions button {
	margin: 0;
	white-space: nowrap;
}
.hint {
	font-size: 12px;
	color: #909399;
	margin-bottom: 6px;
	line-height: 1.5;
}
.hint:last-child {
	margin-bottom: 0;
}
.detail-btn {
	margin: 0;
	padding: 0 12px;
	line-height: 1.8;
	white-space: nowrap;
}
.avatar {
	width: 36px;
	height: 36px;
	border-radius: 50%;
	background: #f0f0f0;
}
.avatar.lg {
	width: 44px;
	height: 44px;
	margin-right: 10px;
}
.money {
	font-variant-numeric: tabular-nums;
}
.cell-multiline {
	white-space: pre-wrap;
	word-break: break-all;
	line-height: 1.35;
}
.tiny {
	font-size: 12px;
	color: #606266;
}
.table-container {
	overflow-x: auto;
}
.uni-pagination-box {
	margin-top: 12px;
}
.row-clickable {
	cursor: pointer;
}
.detail-panel {
	width: min(960px, 94vw);
	max-height: 88vh;
	overflow-x: hidden;
	overflow-y: auto;
	background: #fff;
	border-radius: 10px;
	padding: 16px 18px 20px;
	box-sizing: border-box;
}
.detail-head {
	display: flex;
	align-items: center;
	justify-content: space-between;
	margin-bottom: 12px;
	gap: 12px;
}
.detail-title {
	display: flex;
	align-items: center;
	min-width: 0;
}
.detail-title .name {
	font-size: 16px;
	font-weight: 600;
	color: #303133;
}
.detail-title .sub {
	font-size: 12px;
	color: #909399;
	margin-top: 2px;
	word-break: break-all;
}
.detail-loading {
	padding: 40px 0;
	text-align: center;
	color: #909399;
}
.stat-row {
	display: flex;
	flex-wrap: wrap;
	gap: 10px;
	margin-bottom: 12px;
}
.stat-card {
	flex: 1 1 160px;
	background: #f8fafc;
	border: 1px solid #eef2f7;
	border-radius: 8px;
	padding: 10px 12px;
}
.stat-card .label {
	font-size: 12px;
	color: #909399;
}
.stat-card .value {
	margin-top: 4px;
	font-size: 18px;
	font-weight: 600;
	color: #303133;
	font-variant-numeric: tabular-nums;
}
.chart-grid {
	display: flex;
	flex-wrap: wrap;
	gap: 12px;
}
.chart-box {
	flex: 1 1 420px;
	min-width: 280px;
	border: 1px solid #eef2f7;
	border-radius: 8px;
	padding: 10px 10px 6px;
	box-sizing: border-box;
	overflow: visible;
}
.chart-box.wide {
	flex: 1 1 100%;
}
.chart-title {
	font-size: 13px;
	color: #606266;
	margin-bottom: 4px;
}
.chart-el {
	width: 100%;
	height: 260px;
	overflow: visible;
}
</style>
