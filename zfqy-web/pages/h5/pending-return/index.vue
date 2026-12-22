<template>
	<view class="page">
		<view class="h5-glass-bg" aria-hidden="true">
			<view class="h5-glass-orb h5-glass-orb-a"></view>
			<view class="h5-glass-orb h5-glass-orb-b"></view>
			<view class="h5-glass-orb h5-glass-orb-c"></view>
			<view class="h5-glass-mesh"></view>
		</view>

		<view class="nav-bar">
			<view class="nav-back" @click="goBack">
				<text class="bi bi-chevron-left nav-back-ico"></text>
				<text class="nav-back-txt">返回</text>
			</view>
			<text class="nav-title">待返积分</text>
			<text class="nav-placeholder"></text>
		</view>

		<scroll-view class="scroll" scroll-y :show-scrollbar="false">
			<view class="inner">
				<view class="card h5-glass-panel hero">
					<text class="hero-label">当前月起待返合计</text>
					<text class="hero-val">{{ totalText }} 分</text>
					<text class="hero-sub">当前统计月：{{ currentMonth }}</text>
				</view>

				<!-- <view class="card h5-glass-panel note-card">
					<text class="note-txt">{{ ruleNote }}</text>
				</view> -->

				<view v-if="!loading && !list.length" class="empty h5-glass-panel">
					<text class="empty-txt">暂无可展示的待返分摊。绑定机具并产生合理真实流水后，将按规则在此按月汇总。</text>
				</view>

				<view v-for="row in list" :key="row.month" class="row h5-glass-panel">
					<text class="row-month">{{ row.monthLabel }}</text>
					<text class="row-amt">{{ row.points }} 分</text>
				</view>

				<view v-if="loading" class="loading-tip">
					<text>加载中…</text>
				</view>

				<view class="card h5-glass-panel deferred-card">
					<text class="hero-label">非达标未释放积分</text>
					<text class="deferred-val">{{ deferredUnlockText }} 分</text>
				</view>
				<view class="bottom-spacer"></view>
			</view>
		</scroll-view>
	</view>
</template>

<script>
import { h5PendingReturnPoints } from '@/pages/h5/common/api';

export default {
	data() {
		return {
			loading: false,
			currentMonth: '-',
			list: [],
			totalUpcoming: 0,
			deferredUnlockAmount: 0,
			ruleNote: ''
		};
	},
	computed: {
		totalText() {
			return Number(this.totalUpcoming || 0).toFixed(2);
		},
		deferredUnlockText() {
			return Number(this.deferredUnlockAmount || 0).toFixed(2);
		}
	},
	onShow() {
		this.load();
	},
	methods: {
		goBack() {
			uni.navigateBack({ fail: () => uni.redirectTo({ url: '/pages/h5/mine/index' }) });
		},
		async load() {
			this.loading = true;
			try {
				const res = await h5PendingReturnPoints();
				if (res.code === 460) return;
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '加载失败', icon: 'none' });
					return;
				}
				const d = res.data || {};
				this.currentMonth = d.currentMonth || '-';
				this.list = Array.isArray(d.list) ? d.list : [];
				this.totalUpcoming = Number(d.totalUpcoming || 0);
				this.deferredUnlockAmount = Number(d.deferredUnlockAmount || 0);
				this.ruleNote = d.ruleNote || '';
			} finally {
				this.loading = false;
			}
		}
	}
};
</script>

<style src="@/common/h5-glass.css"></style>
<style scoped>
.page {
	height: 100vh;
	position: relative;
	overflow: hidden;
	box-sizing: border-box;
	background: transparent;
	display: flex;
	flex-direction: column;
}

.nav-bar {
	position: relative;
	z-index: 2;
	flex-shrink: 0;
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: calc(12px + env(safe-area-inset-top, 0px)) 12px 8px;
}
.nav-back {
	flex-shrink: 0;
}
.nav-title {
	color: #0f172a;
	font-size: 17px;
	font-weight: 700;
}
.nav-placeholder {
	min-width: 64px;
}

.scroll {
	flex: 1;
	min-height: 0;
	position: relative;
	z-index: 1;
	box-sizing: border-box;
}
.inner {
	padding: 0 16px 24px;
}

.card {
	padding: 16px 18px;
	margin-bottom: 14px;
}

.hero-label {
	display: block;
	font-size: 12px;
	color: #64748b;
	margin-bottom: 8px;
}
.hero-val {
	display: block;
	font-size: 26px;
	font-weight: 800;
	color: #059669;
	letter-spacing: 0.02em;
}
.hero-sub {
	display: block;
	margin-top: 10px;
	font-size: 12px;
	color: #64748b;
	line-height: 1.55;
}
.deferred-val {
	display: block;
	font-size: 26px;
	font-weight: 800;
	color: #d97706;
	letter-spacing: 0.02em;
}

.note-card {
	padding: 14px 16px;
}
.note-txt {
	font-size: 11px;
	color: #64748b;
	line-height: 1.55;
}

.row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: 14px 18px;
	margin-bottom: 10px;
}
.row-month {
	font-size: 15px;
	font-weight: 600;
	color: #334155;
}
.row-amt {
	font-size: 16px;
	font-weight: 700;
	color: #059669;
	font-variant-numeric: tabular-nums;
}

.empty {
	padding: 20px 16px;
	margin-bottom: 12px;
}
.empty-txt {
	font-size: 13px;
	color: #64748b;
	line-height: 1.55;
}

.loading-tip {
	text-align: center;
	padding: 12px;
	font-size: 12px;
	color: #64748b;
}
.bottom-spacer {
	height: 20px;
}
</style>
