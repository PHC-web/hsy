<template>
	<view class="fix-top-window">
		<view class="uni-header">
			<uni-stat-breadcrumb class="uni-stat-breadcrumb-on-phone" />
		</view>
		<view class="uni-container">
			<view class="page-toolbar">
				<view class="toolbar-copy">
					<view class="hint">
						仅统计「首次绑定机具满 5 天」且「总流水 &gt; 1000」的商户。数据来自汇总表，每天北京时间 17:00 自动刷新；列表按索引排序/检索。提现率单位：元/万。
						平均登录间隔：有登录日记录时按自然日去重算平均间隔；尚无记录时显示「最近登录距今天数」。点击行可打开详情画像。
					</view>
					<view v-if="taskHint" class="hint">{{ taskHint }}</view>
				</view>
				<view class="toolbar-actions">
					<button size="mini" :disabled="loading || refreshing" @click="loadList">刷新</button>
					<button size="mini" type="warn" :loading="refreshing" @click="runRefresh">立即重算画像</button>
				</view>
			</view>
			<view class="table-container-wrapper admin-table-slot">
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
			<view class="uni-pagination-box">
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
			refreshing: false,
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
	mounted() {
		this.loadList();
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
				await this.loadList();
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
