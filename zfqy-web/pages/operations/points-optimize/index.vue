<template>
	<view class="fix-top-window">
		<view class="uni-header">
			<uni-stat-breadcrumb class="uni-stat-breadcrumb-on-phone" />
			<view class="uni-group">
				<button size="mini" :disabled="loading" @click="refreshAll">刷新</button>
			</view>
		</view>
		<view class="uni-container page-wrap">
			<!-- 一级：三大优化能力 -->
			<view class="tab-bar mode-bar">
				<text
					:class="['tab-item', mode === 'login' ? 'tab-active' : '']"
					@click="switchMode('login')"
				>积分优化</text>
				<text
					:class="['tab-item', mode === 'flow' ? 'tab-active' : '']"
					@click="switchMode('flow')"
				>按流水优化</text>
				<text
					:class="['tab-item', mode === 'dailyCap' ? 'tab-active' : '']"
					@click="switchMode('dailyCap')"
				>日盘限额优化</text>
			</view>

			<!-- 积分优化：白名单 / 任务日志 / 月度执行 / 登录周执行 -->
			<template v-if="mode === 'login'">
				<view class="switch-bar">
					<text>登录周：</text>
					<text :class="enabled ? 'on' : 'off'">{{ enabled ? '开' : '关' }}</text>
					<text style="margin-left: 12px">月度：</text>
					<text :class="monthlyEnabled ? 'on' : 'off'">{{ monthlyEnabled ? '开' : '关' }}</text>
					<button size="mini" type="primary" plain @click="goBizConfig">去参数配置</button>
				</view>

				<view class="tab-bar sub-bar">
					<text
						:class="['tab-item', loginTab === 'whitelist' ? 'tab-active' : '']"
						@click="switchLoginTab('whitelist')"
					>白名单</text>
					<text
						:class="['tab-item', loginTab === 'logs' ? 'tab-active' : '']"
						@click="switchLoginTab('logs')"
					>任务日志</text>
					<text
						:class="['tab-item', loginTab === 'monthly' ? 'tab-active' : '']"
						@click="switchLoginTab('monthly')"
					>月度优化执行情况</text>
					<text
						:class="['tab-item', loginTab === 'run' ? 'tab-active' : '']"
						@click="switchLoginTab('run')"
					>登录周优化执行情况</text>
				</view>

				<view v-if="loginTab === 'whitelist'" class="card">
					<view class="hint">
						白名单类型分「登录周优化 / 月度优化」，互不影响；已砍金额不恢复。与流水/日盘白名单也独立。每天 03:00 检查一次，连续未登录已满参数配置天数的会自动移出。
					</view>
					<view class="row">
						<input v-model.trim="wlForm.keyword" class="input" placeholder="搜索：商户编号 / 机具号" />
						<picker :range="wlFilterTypeOptions" range-key="label" @change="onWlFilterTypePick">
							<view class="picker">类型 {{ wlFilterTypeLabel }}</view>
						</picker>
						<button size="mini" :loading="loading" @click="searchWhitelist">搜索</button>
						<button size="mini" :loading="loading" @click="resetWhitelistSearch">清空搜索</button>
					</view>
					<view class="row">
						<input v-model.trim="wlForm.ids" class="input flex" placeholder="加入白名单：商户编号 / 机具号，多个用逗号或换行" />
						<picker :range="wlTypeOptions" range-key="label" @change="onWlTypePick">
							<view class="picker">加入为 {{ wlTypeLabel }}</view>
						</picker>
						<input v-model.trim="wlForm.remark" class="input" placeholder="备注" />
						<button size="mini" type="primary" :loading="loading" @click="addWhitelist">加入</button>
						<button size="mini" :loading="loading" @click="loadWhitelist">刷新列表</button>
					</view>
					<uni-table border stripe :loading="loading" empty-text="暂无白名单">
						<uni-tr>
							<uni-th width="110">商户</uni-th>
							<uni-th width="140">机具号</uni-th>
							<uni-th width="140">商户编号</uni-th>
							<uni-th width="110">白名单类型</uni-th>
							<uni-th width="80">操作人</uni-th>
							<uni-th>备注</uni-th>
							<uni-th width="80">操作</uni-th>
						</uni-tr>
						<uni-tr v-for="item in wlList" :key="item.rowKey || (item.id + '_' + item.type)">
							<uni-td>{{ item.name }}</uni-td>
							<uni-td class="tiny">{{ item.deviceIds || '-' }}</uni-td>
							<uni-td class="tiny">{{ item.userId }}</uni-td>
							<uni-td>{{ item.typeLabel || (item.type === 'monthly' ? '月度优化' : '登录周优化') }}</uni-td>
							<uni-td>{{ item.by || '-' }}</uni-td>
							<uni-td>{{ item.remark || '-' }}</uni-td>
							<uni-td>
								<button size="mini" type="warn" plain @click="removeWhitelist(item)">移出</button>
							</uni-td>
						</uni-tr>
					</uni-table>
					<view class="uni-pagination-box">
						<uni-pagination
							show-icon
							:page-size="wlPage.pageSize"
							v-model="wlPage.currentPage"
							:total="wlPage.total"
							@change="loadWhitelist"
						/>
					</view>
				</view>

				<view v-else-if="loginTab === 'logs'" class="card">
					<view class="hint">记录：登录周/月度优化执行与模拟、人工改片、白名单增删。对账原始片等不记入。</view>
					<view class="row">
						<input
							class="input"
							v-model="logSearchDevice"
							placeholder="机具号"
							confirm-type="search"
							@confirm="searchLogsByDevice"
						/>
						<picker :range="logActionFilterOptions" range-key="label" @change="onLogActionFilterPick">
							<view class="picker">动作 {{ logActionFilterLabel }}</view>
						</picker>
						<button size="mini" type="primary" :disabled="loading" @click="searchLogsByDevice">搜索</button>
						<button size="mini" :disabled="!logMerchant && !logSearchDevice && !logActionFilter" @click="clearLogSearch">清除</button>
						<button size="mini" type="primary" :disabled="!logMerchant || logExporting" @click="exportMerchantLogs">
							{{ logExporting ? '导出中…' : '导出全部日志' }}
						</button>
						<button size="mini" :loading="loading" @click="loadLogs">刷新日志</button>
					</view>
					<view v-if="logCandidates.length > 1" class="row">
						<text class="hint">该机具对应多个商户，请选择：</text>
						<button
							v-for="m in logCandidates"
							:key="m.id"
							size="mini"
							:type="logMerchant && logMerchant.id === m.id ? 'primary' : 'default'"
							@click="pickLogMerchant(m)"
						>
							{{ m.name }}（{{ m.userId }}）
						</button>
					</view>
					<view v-if="logMerchant" class="hint">
						商户：{{ logMerchant.name }}　编号：{{ logMerchant.userId }}　机具号：{{ logSearchDevice }}　共 {{ logPage.total }} 条
					</view>
					<uni-table border stripe :loading="loading" empty-text="暂无日志">
						<uni-tr>
							<uni-th width="150">时间</uni-th>
							<uni-th width="120">动作</uni-th>
							<uni-th width="100">商户名称</uni-th>
							<uni-th width="140">商户编号</uni-th>
							<uni-th width="140">机具号</uni-th>
							<uni-th width="80">优化前</uni-th>
							<uni-th width="80">优化后</uni-th>
							<uni-th width="80">优化额</uni-th>
							<uni-th width="80">周</uni-th>
							<uni-th>备注</uni-th>
						</uni-tr>
						<uni-tr v-for="item in logList" :key="item._id">
							<uni-td>{{ fmtTs(item.create_time) }}</uni-td>
							<uni-td>{{ logActionLabel(item.action) }}</uni-td>
							<uni-td>{{ item.merchant_name || '-' }}</uni-td>
							<uni-td class="tiny">{{ item.merchant_user_id || '-' }}</uni-td>
							<uni-td class="tiny">{{ item.device_ids || '-' }}</uni-td>
							<uni-td>{{ formatLogBefore(item) }}</uni-td>
							<uni-td>{{ formatLogAfter(item) }}</uni-td>
							<uni-td>{{ formatLogAmount(item) }}</uni-td>
							<uni-td>{{ formatLogWeek(item) }}</uni-td>
							<uni-td class="tiny">{{ item.remark || item.batch_id || '' }}</uni-td>
						</uni-tr>
					</uni-table>
					<view class="uni-pagination-box">
						<uni-pagination
							show-icon
							show-page-size
							:page-size="logPage.pageSize"
							:page-size-range="logPageSizeRange"
							v-model="logPage.currentPage"
							:total="logPage.total"
							@change="onLogPageChanged"
							@pageSizeChange="onLogPageSizeChange"
						/>
					</view>
				</view>

				<view v-else-if="loginTab === 'monthly'" class="card">
					<view class="hint">
						系统每天 04:00 自动跑批。满绑定天数当天首砍；之后每月打乱分批 + 每月一次 + 最小间隔；排到当天后还须满「未登录天数」才砍（近期登录过则本月内可追赶）。可在此预览与模拟。
					</view>
					<view class="row">
						<input v-model.trim="monthlyForm.merchantUserId" class="input" placeholder="搜索：商户编号 / 机具号" />
						<button size="mini" :loading="loading" @click="previewMonthly({ resetPage: true })">预览</button>
					</view>
					<uni-table border stripe :loading="loading" empty-text="暂无预览数据">
						<uni-tr>
							<uni-th width="48" align="center">
								<checkbox :checked="monthlyAllChecked" @click.stop.prevent="toggleSelectAllMonthly" />
							</uni-th>
							<uni-th width="100">商户</uni-th>
							<uni-th width="130">机具号</uni-th>
							<uni-th width="140">商户编号</uni-th>
							<uni-th width="140">注册时间</uni-th>
							<uni-th width="80">已优化次数</uni-th>
							<uni-th width="110">上一次优化日期</uni-th>
							<uni-th width="80">优化前</uni-th>
							<uni-th width="80">优化后</uni-th>
							<uni-th width="80">优化额</uni-th>
							<uni-th width="200">操作</uni-th>
						</uni-tr>
						<uni-tr v-for="item in monthlyList" :key="item.id">
							<uni-td align="center">
								<checkbox
									:checked="isMonthlySelected(item)"
									@click.stop.prevent="toggleMonthlySelect(item)"
								/>
							</uni-td>
							<uni-td>{{ item.name }}</uni-td>
							<uni-td class="tiny">{{ item.deviceIds || '-' }}</uni-td>
							<uni-td class="tiny">{{ item.userId || item.id || '-' }}</uni-td>
							<uni-td class="tiny">{{ item.createTime || '-' }}</uni-td>
							<uni-td>{{ item.optCount || 0 }}</uni-td>
							<uni-td>{{ item.lastOptDate || '-' }}</uni-td>
							<uni-td>{{ Number(item.previewBefore || 0).toFixed(2) }}</uni-td>
							<uni-td>{{ Number(item.previewAfter || 0).toFixed(2) }}</uni-td>
							<uni-td>{{ Number(item.previewCut || 0).toFixed(2) }}</uni-td>
							<uni-td>
								<view class="op-btns">
									<button size="mini" type="warn" :loading="running" @click="simulateMonthly(item)">模拟</button>
									<button
										size="mini"
										:type="item.whitelist ? 'default' : 'warn'"
										plain
										@click="toggleMonthlyWhitelist(item)"
									>
										{{ item.whitelist ? '移出白名单' : '加白名单' }}
									</button>
								</view>
							</uni-td>
						</uni-tr>
					</uni-table>
					<view class="uni-pagination-box">
						<uni-pagination
							show-icon
							show-page-size
							:page-size="monthlyPage.pageSize"
							:page-size-range="previewPageSizeRange"
							v-model="monthlyPage.currentPage"
							:total="monthlyPage.total"
							@change="onMonthlyPageChanged"
							@pageSizeChange="onMonthlyPageSizeChange"
						/>
					</view>
				</view>

				<view v-else class="card">
					<view class="row">
						<input v-model.trim="runForm.merchantUserId" class="input" placeholder="搜索：商户编号 / 机具号" />
						<button size="mini" :loading="loading" @click="preview({ resetPage: true })">预览</button>
						<button size="mini" type="warn" :loading="running" :disabled="!enabled" @click="runOnce">执行</button>
						<button size="mini" type="primary" :loading="running" :disabled="!enabled" @click="runAll">执行全体(续跑)</button>
						<button size="mini" type="warn" :loading="running" @click="batchSimulate">批量模拟</button>
					</view>
					<view v-if="taskHint" class="hint">{{ taskHint }}</view>
					<uni-table border stripe :loading="loading" empty-text="暂无预览数据">
						<uni-tr>
							<uni-th width="48" align="center">
								<checkbox :checked="previewAllChecked" @click.stop.prevent="toggleSelectAllPreview" />
							</uni-th>
							<uni-th width="120">商户</uni-th>
							<uni-th width="160">商户编号</uni-th>
							<uni-th width="70">白名单</uni-th>
							<uni-th width="70">闲置天</uni-th>
							<uni-th width="70">应达周</uni-th>
							<uni-th width="70">已执行</uni-th>
							<uni-th width="90">预览动作</uni-th>
							<uni-th width="80">预估砍额</uni-th>
							<uni-th width="260">操作</uni-th>
						</uni-tr>
						<uni-tr v-for="item in previewList" :key="item.id">
							<uni-td align="center">
								<checkbox
									:checked="isPreviewSelected(item)"
									@click.stop.prevent="togglePreviewSelect(item)"
								/>
							</uni-td>
							<uni-td>{{ item.name }}</uni-td>
							<uni-td class="tiny">{{ item.userId || item.id || '-' }}</uni-td>
							<uni-td>{{ item.whitelist ? '是' : '否' }}</uni-td>
							<uni-td>{{ item.idleDays }}</uni-td>
							<uni-td>{{ item.dueWeeks }}</uni-td>
							<uni-td>{{ item.applied }}</uni-td>
							<uni-td>{{ item.previewAction }}</uni-td>
							<uni-td>{{ Number(item.previewCut || 0).toFixed(2) }}</uni-td>
							<uni-td>
								<view class="op-btns">
									<button size="mini" @click="openSlices(item)">积分调整</button>
									<button size="mini" type="warn" :loading="running" @click="simulateWeek(item)">模拟</button>
									<button
										size="mini"
										:type="item.whitelist ? 'default' : 'warn'"
										plain
										@click="toggleWhitelist(item)"
									>
										{{ item.whitelist ? '移出白名单' : '加白名单' }}
									</button>
								</view>
							</uni-td>
						</uni-tr>
					</uni-table>
					<view class="uni-pagination-box">
						<uni-pagination
							show-icon
							show-page-size
							:page-size="previewPage.pageSize"
							:page-size-range="previewPageSizeRange"
							v-model="previewPage.currentPage"
							:total="previewPage.total"
							@change="onPreviewPageChanged"
							@pageSizeChange="onPreviewPageSizeChange"
						/>
					</view>
				</view>
			</template>

			<!-- 按流水优化：总开关 + 白名单 / 任务日志（无手动执行） -->
			<template v-else-if="mode === 'flow'">
				<view class="switch-bar">
					<text>流水优化总开关：</text>
					<text :class="flowEnabled ? 'on' : 'off'">{{ flowEnabled ? '已开启' : '已关闭' }}</text>
					<button size="mini" type="primary" plain @click="goBizConfig">去参数配置</button>
				</view>
				<view class="hint" style="margin-bottom: 12px">
					交易类型风控未命中后，对注册满 N 天且非流水白名单的商户按渠道比例抽检进入「优化管理」待审；不加企微、无手动跑批。加白名单不自动放行已待审单。
				</view>

				<view class="tab-bar sub-bar">
					<text
						:class="['tab-item', flowTab === 'whitelist' ? 'tab-active' : '']"
						@click="switchFlowTab('whitelist')"
					>白名单</text>
					<text
						:class="['tab-item', flowTab === 'logs' ? 'tab-active' : '']"
						@click="switchFlowTab('logs')"
					>任务日志</text>
				</view>

				<view v-if="flowTab === 'whitelist'" class="card">
					<view class="hint">加入后新入账不再进入流水优化抽检；仍可能进入交易类型风控。已待审单不会因加白自动放行。</view>
					<view class="row">
						<input v-model.trim="flowWlForm.keyword" class="input" placeholder="搜索：商户编号 / 机具号" />
						<button size="mini" :loading="loading" @click="searchFlowWhitelist">搜索</button>
						<button size="mini" :loading="loading" @click="resetFlowWhitelistSearch">清空搜索</button>
					</view>
					<view class="row">
						<input v-model.trim="flowWlForm.ids" class="input flex" placeholder="加入白名单：商户编号 / 机具号，多个用逗号或换行" />
						<input v-model.trim="flowWlForm.remark" class="input" placeholder="备注" />
						<button size="mini" type="primary" :loading="loading" @click="addFlowWhitelist">加入</button>
						<button size="mini" :loading="loading" @click="loadFlowWhitelist">刷新列表</button>
					</view>
					<uni-table border stripe :loading="loading" empty-text="暂无白名单">
						<uni-tr>
							<uni-th width="120">商户</uni-th>
							<uni-th width="110">手机</uni-th>
							<uni-th width="140">商户编号</uni-th>
							<uni-th width="140">加入时间</uni-th>
							<uni-th width="80">操作人</uni-th>
							<uni-th>备注</uni-th>
							<uni-th width="80">操作</uni-th>
						</uni-tr>
						<uni-tr v-for="item in flowWlList" :key="item.id">
							<uni-td>{{ item.name }}</uni-td>
							<uni-td>{{ item.mobile || '-' }}</uni-td>
							<uni-td class="tiny">{{ item.userId }}</uni-td>
							<uni-td>{{ item.at || '-' }}</uni-td>
							<uni-td>{{ item.by || '-' }}</uni-td>
							<uni-td>{{ item.remark || '-' }}</uni-td>
							<uni-td>
								<button size="mini" type="warn" plain @click="removeFlowWhitelist(item)">移出</button>
							</uni-td>
						</uni-tr>
					</uni-table>
					<view class="uni-pagination-box">
						<uni-pagination
							show-icon
							:page-size="flowWlPage.pageSize"
							v-model="flowWlPage.currentPage"
							:total="flowWlPage.total"
							@change="loadFlowWhitelist"
						/>
					</view>
				</view>

				<view v-else class="card">
					<view class="hint">仅记录流水优化白名单增删。开关变更请在「参数配置」查看/修改。</view>
					<button size="mini" :loading="loading" @click="loadFlowLogs">刷新日志</button>
					<uni-table border stripe :loading="loading" empty-text="暂无日志">
						<uni-tr>
							<uni-th width="150">时间</uni-th>
							<uni-th width="120">动作</uni-th>
							<uni-th width="100">商户名称</uni-th>
							<uni-th width="140">商户编号</uni-th>
							<uni-th width="80">操作人</uni-th>
							<uni-th>备注</uni-th>
						</uni-tr>
						<uni-tr v-for="item in flowLogList" :key="item._id">
							<uni-td>{{ fmtTs(item.create_time) }}</uni-td>
							<uni-td>{{ logActionLabel(item.action) }}</uni-td>
							<uni-td>{{ item.merchant_name || '-' }}</uni-td>
							<uni-td class="tiny">{{ item.merchant_user_id || '-' }}</uni-td>
							<uni-td>{{ item.operator || '-' }}</uni-td>
							<uni-td class="tiny">{{ item.remark || '' }}</uni-td>
						</uni-tr>
					</uni-table>
					<view class="uni-pagination-box">
						<uni-pagination
							show-icon
							show-page-size
							:page-size="flowLogPage.pageSize"
							:page-size-range="logPageSizeRange"
							v-model="flowLogPage.currentPage"
							:total="flowLogPage.total"
							@change="onFlowLogPageChanged"
							@pageSizeChange="onFlowLogPageSizeChange"
						/>
					</view>
				</view>
			</template>

			<!-- 日盘限额优化：白名单名单 / 限额日志 -->
			<template v-else-if="mode === 'dailyCap'">
				<view class="switch-bar">
					<text>日盘限额总开关：</text>
					<text :class="dailyCapEnabled ? 'on' : 'off'">{{ dailyCapEnabled ? '已开启' : '已关闭' }}</text>
					<button size="mini" type="primary" plain @click="goBizConfig">去参数配置</button>
				</view>
				<view class="hint" style="margin-bottom: 12px">
					用户在 H5「财务管理」确认收款时校验全平台日盘额度；申请与后台同意不拦。白名单仅豁免日盘限额。
				</view>

				<view class="tab-bar sub-bar">
					<text
						:class="['tab-item', dailyCapTab === 'whitelist' ? 'tab-active' : '']"
						@click="switchDailyCapTab('whitelist')"
					>白名单名单</text>
					<text
						:class="['tab-item', dailyCapTab === 'logs' ? 'tab-active' : '']"
						@click="switchDailyCapTab('logs')"
					>限额日志</text>
				</view>

				<view v-if="dailyCapTab === 'whitelist'" class="card">
					<view class="hint">根据有效期显示是否生效（北京时间自然日，含结束日当天）。</view>
					<view class="row">
						<input v-model.trim="dailyCapWlKeyword" class="input" placeholder="搜索：商户编号 / 机具号" />
						<button size="mini" :loading="loading" @click="searchDailyCapWhitelist">搜索</button>
						<button size="mini" :loading="loading" @click="resetDailyCapWhitelistSearch">清空搜索</button>
					</view>
					<view class="row">
						<input
							v-model.trim="dailyCapWlForm.ids"
							class="input flex"
							placeholder="加入：商户编号 / 机具号，多个用逗号或换行"
						/>
					</view>
					<view class="row">
						<label class="chk" @click="dailyCapWlForm.permanent = !dailyCapWlForm.permanent">
							<checkbox :checked="dailyCapWlForm.permanent" />
							<text>永久有效</text>
						</label>
						<picker
							v-if="!dailyCapWlForm.permanent"
							mode="date"
							:value="dailyCapWlForm.startDate"
							@change="onDailyCapWlStart"
						>
							<view class="picker">开始 {{ dailyCapWlForm.startDate || '选日期' }}</view>
						</picker>
						<picker
							v-if="!dailyCapWlForm.permanent"
							mode="date"
							:value="dailyCapWlForm.endDate"
							@change="onDailyCapWlEnd"
						>
							<view class="picker">结束 {{ dailyCapWlForm.endDate || '选日期' }}</view>
						</picker>
						<input v-model.trim="dailyCapWlForm.remark" class="input" placeholder="备注" />
						<button size="mini" type="primary" :loading="loading" @click="addDailyCapWhitelist">加入</button>
					</view>
					<uni-table border stripe :loading="loading" empty-text="暂无白名单">
						<uni-tr>
							<uni-th width="110">商户</uni-th>
							<uni-th width="100">手机</uni-th>
							<uni-th width="140">商户编号</uni-th>
							<uni-th width="80">状态</uni-th>
							<uni-th width="160">有效期</uni-th>
							<uni-th width="140">加入时间</uni-th>
							<uni-th width="80">操作人</uni-th>
							<uni-th>备注</uni-th>
							<uni-th width="80">操作</uni-th>
						</uni-tr>
						<uni-tr v-for="item in dailyCapWlList" :key="item.id">
							<uni-td>{{ item.name }}</uni-td>
							<uni-td>{{ item.mobile || '-' }}</uni-td>
							<uni-td class="tiny">{{ item.userId }}</uni-td>
							<uni-td>
								<text :class="item.active ? 'tag-on' : 'tag-off'">{{ item.activeText || '-' }}</text>
							</uni-td>
							<uni-td>
								{{ item.permanent ? '永久' : `${item.startDate || '-'} ~ ${item.endDate || '-'}` }}
							</uni-td>
							<uni-td>{{ item.at || '-' }}</uni-td>
							<uni-td>{{ item.by || '-' }}</uni-td>
							<uni-td>{{ item.remark || '-' }}</uni-td>
							<uni-td>
								<button size="mini" type="warn" plain @click="removeDailyCapWhitelist(item)">移出</button>
							</uni-td>
						</uni-tr>
					</uni-table>
					<view class="uni-pagination-box">
						<uni-pagination
							show-icon
							:page-size="dailyCapWlPage.pageSize"
							v-model="dailyCapWlPage.currentPage"
							:total="dailyCapWlPage.total"
							@change="loadDailyCapWhitelist"
						/>
					</view>
				</view>

				<view v-else class="card">
					<view class="hint">记录用户确认收款时因日盘额度不足被拦截的提现单（单据状态不变，可稍后重试）。</view>
					<view class="row">
						<input
							v-model.trim="dailyCapLogKeyword"
							class="input flex"
							placeholder="搜索：商户编号 / 提现单号 / 机具号"
						/>
						<button size="mini" :loading="loading" @click="searchDailyCapLogs">搜索</button>
						<button size="mini" :loading="loading" @click="resetDailyCapLogSearch">清空</button>
					</view>
					<uni-table border stripe empty-text="暂无限额日志" :loading="loading" class="daily-cap-log-table">
						<uni-tr>
							<uni-th width="136">拦截时间</uni-th>
							<uni-th width="88">商户</uni-th>
							<uni-th width="120">商户编号</uni-th>
							<uni-th width="128">提现单号</uni-th>
							<uni-th width="78">应付金额</uni-th>
							<uni-th width="120">微信状态</uni-th>
							<uni-th width="420">拦截明细</uni-th>
						</uni-tr>
						<uni-tr v-for="item in dailyCapLogList" :key="item.id">
							<uni-td>{{ item.blockTime || '-' }}</uni-td>
							<uni-td>{{ item.name }}</uni-td>
							<uni-td class="tiny">{{ item.merchantUserId || '-' }}</uni-td>
							<uni-td class="tiny">{{ item.withdrawNo || '-' }}</uni-td>
							<uni-td>{{ Number(item.payable || 0).toFixed(2) }}</uni-td>
							<uni-td class="tiny">{{ item.transferState || '-' }}</uni-td>
							<uni-td class="daily-cap-detail">{{ item.detail || '-' }}</uni-td>
						</uni-tr>
					</uni-table>
					<view class="uni-pagination-box">
						<uni-pagination
							show-icon
							:page-size="dailyCapLogPage.pageSize"
							v-model="dailyCapLogPage.currentPage"
							:total="dailyCapLogPage.total"
							@change="loadDailyCapLogs"
						/>
					</view>
				</view>
			</template>
		</view>

		<uni-popup ref="slicePopup" type="center">
			<view class="slice-modal">
				<view class="slice-title">积分调整 · {{ sliceMerchant.name || sliceMerchant.userId }}</view>
				<view class="hint">
					白名单：{{ sliceMerchant.whitelist ? '是' : '否' }} · 已执行={{ sliceMerchant.applied }} ·
					应达周={{ sliceMerchant.dueWeeks }}
				</view>
				<scroll-view scroll-y class="slice-scroll">
					<view v-for="group in sliceGroupsByMonth" :key="group.targetYm" class="slice-month-block">
						<view class="slice-month-head">
							<text class="slice-month-title">待返月份 {{ group.targetYmLabel }}</text>
							<text class="slice-month-sum">
								共 {{ group.slices.length }} 片 · 生效合计 {{ group.effectiveSum }}
							</text>
						</view>
						<view v-for="s in group.slices" :key="s.id" class="slice-row">
							<text class="slice-meta">
								来源 {{ s.sourceYm }} · 第 {{ Number(s.sliceIndex) + 1 }} 档（#{{ s.sliceIndex }}）
								{{ s.isClaimed ? '（已领）' : '' }}
								{{ s.optSkip ? ' · 后续不优化' : '' }}
							</text>
							<text>原始 {{ s.original }} / 优化后 {{ s.system }} / 生效 {{ s.effective }}</text>
							<view v-if="!s.isClaimed" class="slice-edit">
								<input v-model="s._edit" class="input slice-amt" type="digit" placeholder="人工金额" />
								<button size="mini" type="primary" @click="saveSlice(s)">保存</button>
								<label class="opt-skip-label" @click.stop.prevent="toggleOptSkip(s)">
									<checkbox :checked="!!s.optSkip" />
									<text>后续不优化</text>
								</label>
							</view>
						</view>
					</view>
					<view v-if="!sliceList.length" class="hint">暂无分片（可先点对账）</view>
				</scroll-view>
				<view class="row end">
					<button size="mini" @click="reconcileSlices">对账原始片</button>
					<button size="mini" @click="closeSlices">关闭</button>
				</view>
			</view>
		</uni-popup>
		<!-- #ifndef H5 -->
		<fix-window />
		<!-- #endif -->
	</view>
</template>

<script>
import * as XLSX from 'xlsx';
import { syncOpsListPageSize } from '@/pages/operations/utils/sync-page-size.js';

function todayYmd() {
	const d = new Date();
	const p = (n) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export default {
	data() {
		return {
			/** 一级：login / flow / dailyCap */
			mode: 'login',
			/** 登录时间优化下二级：run / whitelist / logs */
			loginTab: 'whitelist',
			/** 流水优化下二级：whitelist / logs */
			flowTab: 'whitelist',
			/** 日盘限额下二级：whitelist / logs */
			dailyCapTab: 'whitelist',
			loading: false,
			running: false,
			enabled: false,
			monthlyEnabled: false,
			flowEnabled: false,
			dailyCapEnabled: false,
			previewList: [],
			previewSelected: {},
			previewPage: { currentPage: 1, pageSize: 5, total: 0 },
			previewPageSizeRange: [5, 10],
			runForm: { merchantUserId: '' },
			monthlyForm: { merchantUserId: '' },
			monthlyList: [],
			monthlySelected: {},
			monthlyPage: { currentPage: 1, pageSize: 10, total: 0 },
			taskHint: '',
			batchId: '',
			wlForm: { ids: '', remark: '', keyword: '', type: 'login', filterType: '' },
			wlTypeOptions: [
				{ value: 'login', label: '登录周优化' },
				{ value: 'monthly', label: '月度优化' },
				{ value: 'both', label: '登录周+月度' }
			],
			wlFilterTypeOptions: [
				{ value: '', label: '全部' },
				{ value: 'login', label: '登录周优化' },
				{ value: 'monthly', label: '月度优化' }
			],
			wlList: [],
			wlPage: { currentPage: 1, pageSize: 20, total: 0 },
			flowWlForm: { ids: '', remark: '', keyword: '' },
			flowWlList: [],
			flowWlPage: { currentPage: 1, pageSize: 20, total: 0 },
			logList: [],
			logPage: { currentPage: 1, pageSize: 20, total: 0 },
			logSearchDevice: '',
			logActionFilter: '',
			logActionFilterOptions: [
				{ value: '', label: '全部' },
				{ value: 'login_week_up', label: '登录周优化' },
				{ value: 'login_week_sim', label: '模拟砍一周' },
				{ value: 'monthly_up', label: '月度优化' },
				{ value: 'monthly_sim', label: '模拟月度优化' },
				{ value: 'manual_set', label: '人工改片' },
				{ value: 'manual_clear', label: '清人工/恢复系统' },
				{ value: 'restore_original_all', label: '一键回到优化前' },
				{ value: 'slice_opt_skip', label: '标记后续不优化' },
				{ value: 'slice_opt_unskip', label: '取消后续不优化' },
				{ value: 'whitelist_add', label: '加入登录周白名单' },
				{ value: 'whitelist_remove', label: '移出登录周白名单' },
				{ value: 'month_whitelist_add', label: '加入月度白名单' },
				{ value: 'month_whitelist_remove', label: '移出月度白名单' },
				{ value: 'skip_disabled', label: '总开关关闭跳过' }
			],
			logMerchant: null,
			logCandidates: [],
			logExporting: false,
			flowLogList: [],
			flowLogPage: { currentPage: 1, pageSize: 20, total: 0 },
			logPageSizeRange: [20, 50, 100],
			dailyCapWlKeyword: '',
			dailyCapWlList: [],
			dailyCapWlPage: { currentPage: 1, pageSize: 20, total: 0 },
			dailyCapWlForm: {
				ids: '',
				remark: '',
				permanent: true,
				startDate: todayYmd(),
				endDate: ''
			},
			dailyCapLogKeyword: '',
			dailyCapLogList: [],
			dailyCapLogPage: { currentPage: 1, pageSize: 20, total: 0 },
			sliceMerchant: {},
			sliceList: []
		};
	},
	onLoad(query) {
		const uid = query && query.merchantUserId ? decodeURIComponent(String(query.merchantUserId)) : '';
		if (uid) {
			this.runForm.merchantUserId = uid;
			this.loginTab = 'run';
			this.$nextTick(() => {
				this.preview().then(() => {
					if (String(query.openSlices || '') === '1') {
						this.openSlices({ userId: uid, id: uid });
					}
				});
			});
		}
	},
	mounted() {
		if (!this.runForm.merchantUserId) this.refreshAll();
		else this.loadEnabled();
	},
	computed: {
		previewAllChecked() {
			const list = this.previewList || [];
			if (!list.length) return false;
			return list.every((item) => this.isPreviewSelected(item));
		},
		previewSelectedIds() {
			return Object.keys(this.previewSelected || {}).filter((k) => this.previewSelected[k]);
		},
		monthlyAllChecked() {
			const list = this.monthlyList || [];
			if (!list.length) return false;
			return list.every((item) => this.isMonthlySelected(item));
		},
		wlTypeLabel() {
			const hit = (this.wlTypeOptions || []).find((x) => x.value === this.wlForm.type);
			return (hit && hit.label) || '登录周优化';
		},
		wlFilterTypeLabel() {
			const hit = (this.wlFilterTypeOptions || []).find((x) => x.value === this.wlForm.filterType);
			return (hit && hit.label) || '全部';
		},
		logActionFilterLabel() {
			const hit = (this.logActionFilterOptions || []).find((x) => x.value === this.logActionFilter);
			return (hit && hit.label) || '全部';
		},
		/** 按目标待返月分组，便于一眼区分月份 */
		sliceGroupsByMonth() {
			const map = new Map();
			for (const s of this.sliceList || []) {
				const ym = String(s.targetYm || '').trim() || '未知';
				if (!map.has(ym)) map.set(ym, []);
				map.get(ym).push(s);
			}
			const yms = [...map.keys()].sort((a, b) => String(a).localeCompare(String(b)));
			return yms.map((ym) => {
				const slices = map.get(ym) || [];
				let sum = 0;
				for (const s of slices) sum += Number(s.effective || 0);
				const [ys, ms] = String(ym).split('-');
				const m = Number(ms);
				const label =
					ys && Number.isFinite(m) ? `${ys}年${m}月` : ym;
				return {
					targetYm: ym,
					targetYmLabel: label,
					slices,
					effectiveSum: Number(sum.toFixed(2))
				};
			});
		}
	},
	methods: {
		fmtTs(ts) {
			const n = Number(ts || 0);
			if (!n) return '-';
			const d = new Date(n);
			const p = (x) => String(x).padStart(2, '0');
			return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(
				d.getSeconds()
			)}`;
		},
		logActionLabel(action) {
			const map = {
				login_week_up: '登录周优化',
				login_week_sim: '模拟砍一周',
				monthly_up: '月度优化',
				monthly_sim: '模拟月度优化',
				skip_disabled: '总开关关闭跳过',
				manual_set: '人工改片',
				manual_clear: '清人工/恢复系统',
				restore_original_all: '一键回到优化前',
				slice_opt_skip: '标记后续不优化',
				slice_opt_unskip: '取消后续不优化',
				whitelist_add: '加入登录周白名单',
				whitelist_remove: '移出登录周白名单',
				month_whitelist_add: '加入月度白名单',
				month_whitelist_remove: '移出月度白名单',
				flow_whitelist_add: '加入流水白名单',
				flow_whitelist_remove: '移出流水白名单'
			};
			return map[action] || action || '-';
		},
		onWlTypePick(e) {
			const idx = Number(e && e.detail && e.detail.value);
			const opt = (this.wlTypeOptions || [])[idx];
			if (opt) this.wlForm.type = opt.value;
		},
		onWlFilterTypePick(e) {
			const idx = Number(e && e.detail && e.detail.value);
			const opt = (this.wlFilterTypeOptions || [])[idx];
			if (opt) {
				this.wlForm.filterType = opt.value;
				this.wlPage.currentPage = 1;
				this.loadWhitelist();
			}
		},
		onLogActionFilterPick(e) {
			const idx = Number(e && e.detail && e.detail.value);
			const opt = (this.logActionFilterOptions || [])[idx];
			if (opt) {
				this.logActionFilter = opt.value;
				this.logPage.currentPage = 1;
				this.loadLogs();
			}
		},
		formatLogMoney(v) {
			if (v == null || v === '') return '-';
			const n = Number(v);
			if (!Number.isFinite(n)) return '-';
			return n.toFixed(2);
		},
		formatLogBefore(item) {
			if (!item) return '-';
			return this.formatLogMoney(item.before_total);
		},
		formatLogAfter(item) {
			if (!item) return '-';
			return this.formatLogMoney(item.after_total);
		},
		formatLogAmount(item) {
			if (!item) return '-';
			return Number(item.cut_total || 0).toFixed(2);
		},
		formatLogWeek(item) {
			if (!item) return '-';
			if (item.before_week == null && item.after_week == null) return '-';
			return `${item.before_week ?? ''}→${item.after_week ?? ''}`;
		},
		goBizConfig() {
			uni.navigateTo({ url: '/pages/system/biz-config/index' });
		},
		async refreshAll() {
			if (this.mode === 'flow') {
				await this.loadFlowEnabled();
				if (this.flowTab === 'whitelist') await this.loadFlowWhitelist();
				else await this.loadFlowLogs();
				return;
			}
			if (this.mode === 'dailyCap') {
				await this.loadDailyCapEnabled();
				if (this.dailyCapTab === 'whitelist') await this.loadDailyCapWhitelist();
				else await this.loadDailyCapLogs();
				return;
			}
			await this.loadEnabled();
			if (this.loginTab === 'run') await this.preview();
			else if (this.loginTab === 'monthly') await this.previewMonthly();
			else if (this.loginTab === 'whitelist') await this.loadWhitelist();
			else await this.loadLogs();
		},
		switchMode(m) {
			if (m === this.mode) return;
			this.mode = m;
			this.refreshAll();
		},
		switchLoginTab(t) {
			this.loginTab = t;
			if (t === 'run') this.preview();
			if (t === 'monthly') this.previewMonthly();
			if (t === 'whitelist') this.loadWhitelist();
			if (t === 'logs') this.loadLogs();
		},
		switchFlowTab(t) {
			this.flowTab = t;
			if (t === 'whitelist') this.loadFlowWhitelist();
			if (t === 'logs') this.loadFlowLogs();
		},
		switchDailyCapTab(t) {
			this.dailyCapTab = t;
			if (t === 'whitelist') this.loadDailyCapWhitelist();
			if (t === 'logs') this.loadDailyCapLogs();
		},
		async loadEnabled() {
			try {
				const res = await this.$request('bizConfigGet', {}, { functionName: 'merchant' });
				if (res.code === 0) {
					this.enabled = !!(res.data && res.data.pointsOptimizeLoginEnabled);
					this.monthlyEnabled = !!(res.data && res.data.pointsOptimizeMonthlyEnabled);
					this.flowEnabled = !!(res.data && res.data.pointsOptimizeFlowEnabled);
					this.dailyCapEnabled = !!(res.data && res.data.withdrawDailyCapEnabled);
				}
			} catch (e) {}
		},
		async loadFlowEnabled() {
			try {
				const res = await this.$request('bizConfigGet', {}, { functionName: 'merchant' });
				if (res.code === 0) this.flowEnabled = !!(res.data && res.data.pointsOptimizeFlowEnabled);
			} catch (e) {}
		},
		async loadDailyCapEnabled() {
			try {
				const res = await this.$request('bizConfigGet', {}, { functionName: 'merchant' });
				if (res.code === 0) {
					this.dailyCapEnabled = !!(res.data && res.data.withdrawDailyCapEnabled);
				}
			} catch (e) {}
		},
		onDailyCapWlStart(e) {
			this.dailyCapWlForm.startDate = e.detail.value;
		},
		onDailyCapWlEnd(e) {
			this.dailyCapWlForm.endDate = e.detail.value;
		},
		searchDailyCapWhitelist() {
			this.dailyCapWlPage.currentPage = 1;
			this.loadDailyCapWhitelist();
		},
		resetDailyCapWhitelistSearch() {
			this.dailyCapWlKeyword = '';
			this.searchDailyCapWhitelist();
		},
		async loadDailyCapWhitelist() {
			this.loading = true;
			try {
				const res = await this.$request(
					'withdrawDailyCapWhitelistList',
					{
						page: this.dailyCapWlPage.currentPage,
						pageSize: this.dailyCapWlPage.pageSize,
						keyword: this.dailyCapWlKeyword
					},
					{ functionName: 'merchant' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '加载失败', icon: 'none' });
					return;
				}
				this.dailyCapWlList = (res.data && res.data.list) || [];
				this.dailyCapWlPage.total = Number((res.data && res.data.total) || 0);
			} finally {
				this.loading = false;
			}
		},
		async addDailyCapWhitelist() {
			if (!String(this.dailyCapWlForm.ids || '').trim()) {
				uni.showToast({ title: '请填写商户编号或机具号', icon: 'none' });
				return;
			}
			if (!this.dailyCapWlForm.permanent && !this.dailyCapWlForm.endDate) {
				uni.showToast({ title: '请选择结束日期或勾选永久', icon: 'none' });
				return;
			}
			this.loading = true;
			try {
				const res = await this.$request(
					'withdrawDailyCapWhitelistAdd',
					{
						ids: this.dailyCapWlForm.ids,
						remark: this.dailyCapWlForm.remark,
						permanent: !!this.dailyCapWlForm.permanent,
						startDate: this.dailyCapWlForm.startDate,
						endDate: this.dailyCapWlForm.endDate
					},
					{ functionName: 'merchant' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '加入失败', icon: 'none' });
					return;
				}
				const failed = (res.data && res.data.failed) || [];
				uni.showToast({
					title: failed.length ? `成功 ${res.data.ok}，失败 ${failed.length}` : '已加入',
					icon: failed.length ? 'none' : 'success'
				});
				this.dailyCapWlForm.ids = '';
				this.dailyCapWlForm.remark = '';
				await this.loadDailyCapWhitelist();
			} finally {
				this.loading = false;
			}
		},
		async removeDailyCapWhitelist(item) {
			const ok = await this.confirmRun(`移出日盘白名单：${item.name || item.userId}？`);
			if (!ok) return;
			this.loading = true;
			try {
				const res = await this.$request(
					'withdrawDailyCapWhitelistRemove',
					{ merchantUserId: item.userId || item.id },
					{ functionName: 'merchant' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '移出失败', icon: 'none' });
					return;
				}
				uni.showToast({ title: '已移出', icon: 'success' });
				await this.loadDailyCapWhitelist();
			} finally {
				this.loading = false;
			}
		},
		searchDailyCapLogs() {
			this.dailyCapLogPage.currentPage = 1;
			this.loadDailyCapLogs();
		},
		resetDailyCapLogSearch() {
			this.dailyCapLogKeyword = '';
			this.searchDailyCapLogs();
		},
		async loadDailyCapLogs() {
			this.loading = true;
			try {
				const res = await this.$request(
					'withdrawDailyCapBlockLogList',
					{
						page: this.dailyCapLogPage.currentPage,
						pageSize: this.dailyCapLogPage.pageSize,
						keyword: this.dailyCapLogKeyword
					},
					{ functionName: 'merchant' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '加载失败', icon: 'none' });
					return;
				}
				this.dailyCapLogList = (res.data && res.data.list) || [];
				this.dailyCapLogPage.total = Number((res.data && res.data.total) || 0);
			} finally {
				this.loading = false;
			}
		},
		async preview(options = {}) {
			const resetPage = !!(options && options.resetPage);
			if (resetPage) this.previewPage.currentPage = 1;
			this.loading = true;
			try {
				const kw = this.runForm.merchantUserId || undefined;
				const res = await this.$request(
					'pointsOptimizeLoginPreview',
					{
						merchantUserId: kw,
						page: kw ? 1 : this.previewPage.currentPage,
						pageSize: kw ? 1 : this.previewPage.pageSize
					},
					{ functionName: 'points-optimize-admin' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '预览失败', icon: 'none' });
					return;
				}
				this.enabled = !!(res.data && res.data.enabled);
				this.previewList = (res.data && res.data.list) || [];
				this.previewPage.total = Number((res.data && res.data.total) || 0);
				if (kw) {
					this.previewPage.currentPage = 1;
					this.previewPage.total = this.previewList.length;
				} else {
					syncOpsListPageSize(this.previewPage, res.data);
				}
				this.previewSelected = {};
			} finally {
				this.loading = false;
			}
		},
		onPreviewPageChanged(page) {
			const p = typeof page === 'number' ? page : Number(page?.current || page?.currentPage || page?.page || 1);
			this.previewPage.currentPage = Number.isFinite(p) && p > 0 ? p : 1;
			this.preview();
		},
		onPreviewPageSizeChange(size) {
			let s = 20;
			if (typeof size === 'number' && Number.isFinite(size)) s = size;
			else if (size && typeof size === 'object') {
				s = Number(size.pageSize != null ? size.pageSize : size.size);
			} else {
				s = Number(size);
			}
			this.previewPage.pageSize = Number.isFinite(s) && s > 0 ? Math.min(10, s) : 5;
			this.previewPage.currentPage = 1;
			this.preview();
		},
		previewRowKey(item) {
			return String((item && (item.userId || item.id)) || '');
		},
		isPreviewSelected(item) {
			const k = this.previewRowKey(item);
			return !!(k && this.previewSelected[k]);
		},
		togglePreviewSelect(item) {
			const k = this.previewRowKey(item);
			if (!k) return;
			this.previewSelected = { ...this.previewSelected, [k]: !this.previewSelected[k] };
		},
		toggleSelectAllPreview() {
			const list = this.previewList || [];
			const allOn = list.length && list.every((item) => this.isPreviewSelected(item));
			const next = {};
			if (!allOn) {
				for (const item of list) {
					const k = this.previewRowKey(item);
					if (k) next[k] = true;
				}
			}
			this.previewSelected = next;
		},
		async runOnce() {
			const ok = await this.confirmRun('对当前条件执行一次优化？');
			if (!ok) return;
			this.running = true;
			try {
				const res = await this.$request(
					'pointsOptimizeLoginRun',
					{ merchantUserId: this.runForm.merchantUserId || undefined },
					{ functionName: 'points-optimize-admin' }
				);
				uni.showToast({ title: res.message || (res.code === 0 ? '完成' : '失败'), icon: 'none' });
				await this.preview();
			} finally {
				this.running = false;
			}
		},
		async simulateWeek(item) {
			const uid = item && (item.userId || item.id);
			if (!uid) {
				uni.showToast({ title: '请指定商户', icon: 'none' });
				return;
			}
			const ok = await this.confirmRun(`对商户 ${uid} 模拟砍一周（各未领自动片 ×0.75）？白名单会跳过。`);
			if (!ok) return;
			this.running = true;
			try {
				const res = await this.$request(
					'pointsOptimizeLoginSimulateWeek',
					{ merchantUserId: uid },
					{ functionName: 'points-optimize-admin' }
				);
				uni.showToast({ title: res.message || (res.code === 0 ? '完成' : '失败'), icon: 'none' });
				this.runForm.merchantUserId = String(uid);
				await this.preview();
			} finally {
				this.running = false;
			}
		},
		async batchSimulate() {
			const ids = this.previewSelectedIds;
			if (!ids.length) {
				uni.showToast({ title: '请先勾选商户', icon: 'none' });
				return;
			}
			const ok = await this.confirmRun(`对已选 ${ids.length} 个商户各模拟砍一周？白名单会跳过，金额真实落库。`);
			if (!ok) return;
			this.running = true;
			try {
				let okN = 0;
				let skipN = 0;
				let failN = 0;
				for (const uid of ids) {
					const res = await this.$request(
						'pointsOptimizeLoginSimulateWeek',
						{ merchantUserId: uid },
						{ functionName: 'points-optimize-admin' }
					);
					if (res.code !== 0) {
						failN += 1;
						continue;
					}
					const action = res.data && res.data.action;
					if (action === 'skip_whitelist' || action === 'skip_empty') skipN += 1;
					else okN += 1;
				}
				uni.showToast({
					title: `完成：成功${okN} 跳过${skipN} 失败${failN}`,
					icon: 'none',
					duration: 2500
				});
				await this.preview();
			} finally {
				this.running = false;
			}
		},
		async runAll() {
			const ok = await this.confirmRun('将按 _id 游标分批执行全体商户优化，确认？');
			if (!ok) return;
			this.running = true;
			this.batchId = '';
			try {
				let guard = 0;
				let cursor = '';
				let batchId = '';
				for (;;) {
					guard += 1;
					if (guard > 5000) break;
					const res = await this.$request(
						'pointsOptimizeLoginRun',
						{ batchId: batchId || undefined, cursor: cursor || undefined, chunkSize: 15 },
						{ functionName: 'points-optimize-admin' }
					);
					if (res.code !== 0) {
						uni.showToast({ title: res.message || '执行失败', icon: 'none' });
						break;
					}
					const d = res.data || {};
					batchId = d.batchId || batchId;
					this.batchId = batchId;
					cursor = d.nextCursor || '';
					this.taskHint = `batch=${batchId} scanned=${d.scanned} upgraded=${d.upgraded} wlSkip=${d.skippedWhitelist} cut=${d.cutTotal}`;
					if (d.done) break;
				}
				uni.showToast({ title: '全体任务结束', icon: 'success' });
			} finally {
				this.running = false;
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
		async loadWhitelist() {
			this.loading = true;
			try {
				const res = await this.$request(
					'pointsOptimizeWhitelistList',
					{
						page: this.wlPage.currentPage,
						pageSize: this.wlPage.pageSize,
						keyword: this.wlForm.keyword || undefined,
						type: this.wlForm.filterType || undefined
					},
					{ functionName: 'points-optimize-admin' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '加载失败', icon: 'none' });
					return;
				}
				this.wlList = (res.data && res.data.list) || [];
				this.wlPage.total = Number((res.data && res.data.total) || 0);
				syncOpsListPageSize(this.wlPage, res.data);
			} finally {
				this.loading = false;
			}
		},
		searchWhitelist() {
			this.wlPage.currentPage = 1;
			return this.loadWhitelist();
		},
		resetWhitelistSearch() {
			this.wlForm.keyword = '';
			this.wlForm.filterType = '';
			this.wlPage.currentPage = 1;
			return this.loadWhitelist();
		},
		async addWhitelist() {
			const raw = String(this.wlForm.ids || '')
				.split(/[\n,，;\s]+/)
				.map((x) => x.trim())
				.filter(Boolean);
			if (!raw.length) {
				uni.showToast({ title: '请输入商户编号', icon: 'none' });
				return;
			}
			this.loading = true;
			try {
				const res = await this.$request(
					'pointsOptimizeWhitelistAdd',
					{
						merchantUserIds: raw,
						remark: this.wlForm.remark,
						type: this.wlForm.type || 'login'
					},
					{ functionName: 'points-optimize-admin' }
				);
				uni.showToast({ title: res.message || '完成', icon: 'none' });
				this.wlForm.ids = '';
				await this.loadWhitelist();
			} finally {
				this.loading = false;
			}
		},
		async removeWhitelist(item) {
			const typeLabel = item.typeLabel || (item.type === 'monthly' ? '月度优化' : '登录周优化');
			const ok = await this.confirmRun(`移出${typeLabel}白名单：${item.name || item.userId}？`);
			if (!ok) return;
			const res = await this.$request(
				'pointsOptimizeWhitelistRemove',
				{
					merchantUserId: item.userId || item.id,
					type: item.type || 'login'
				},
				{ functionName: 'points-optimize-admin' }
			);
			uni.showToast({ title: res.message || '完成', icon: 'none' });
			await this.loadWhitelist();
		},
		isMonthlySelected(item) {
			const id = item && (item.id || item.userId);
			return !!(id && this.monthlySelected[id]);
		},
		toggleMonthlySelect(item) {
			const id = item && (item.id || item.userId);
			if (!id) return;
			this.$set(this.monthlySelected, id, !this.monthlySelected[id]);
		},
		toggleSelectAllMonthly() {
			const all = this.monthlyAllChecked;
			const next = {};
			if (!all) {
				for (const item of this.monthlyList || []) {
					const id = item.id || item.userId;
					if (id) next[id] = true;
				}
			}
			this.monthlySelected = next;
		},
		onMonthlyPageChanged() {
			this.previewMonthly();
		},
		onMonthlyPageSizeChange(e) {
			const size = Number((e && (e.value || e.pageSize)) || this.monthlyPage.pageSize) || 10;
			this.monthlyPage.pageSize = size;
			this.monthlyPage.currentPage = 1;
			this.previewMonthly();
		},
		async previewMonthly(options = {}) {
			const resetPage = !!(options && options.resetPage);
			if (resetPage) this.monthlyPage.currentPage = 1;
			this.loading = true;
			try {
				const res = await this.$request(
					'pointsOptimizeMonthlyPreview',
					{
						page: this.monthlyPage.currentPage,
						pageSize: this.monthlyPage.pageSize,
						merchantUserId: this.monthlyForm.merchantUserId || undefined
					},
					{ functionName: 'points-optimize-admin' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '预览失败', icon: 'none' });
					return;
				}
				this.monthlyEnabled = !!(res.data && res.data.enabled);
				this.monthlyList = (res.data && res.data.list) || [];
				this.monthlyPage.total = Number((res.data && res.data.total) || 0);
			} finally {
				this.loading = false;
			}
		},
		async simulateMonthly(item) {
			const uid = item && (item.userId || item.id);
			if (!uid) return;
			const ok = await this.confirmRun(`模拟月度优化（会真实改数）：${item.name || uid}？`);
			if (!ok) return;
			this.running = true;
			try {
				const res = await this.$request(
					'pointsOptimizeMonthlySimulate',
					{ merchantUserId: uid },
					{ functionName: 'points-optimize-admin' }
				);
				uni.showToast({ title: res.message || '完成', icon: 'none' });
				await this.previewMonthly();
			} finally {
				this.running = false;
			}
		},
		async toggleMonthlyWhitelist(item) {
			const uid = item && (item.userId || item.id);
			if (!uid) return;
			const add = !item.whitelist;
			const ok = await this.confirmRun(
				`${add ? '加入' : '移出'}月度优化白名单：${item.name || uid}？`
			);
			if (!ok) return;
			const action = add ? 'pointsOptimizeWhitelistAdd' : 'pointsOptimizeWhitelistRemove';
			const res = await this.$request(
				action,
				{ merchantUserId: uid, type: 'monthly' },
				{ functionName: 'points-optimize-admin' }
			);
			uni.showToast({ title: res.message || '完成', icon: 'none' });
			await this.previewMonthly();
		},
		async loadFlowWhitelist() {
			this.loading = true;
			try {
				const res = await this.$request(
					'pointsFlowOptimizeWhitelistList',
					{
						page: this.flowWlPage.currentPage,
						pageSize: this.flowWlPage.pageSize,
						keyword: this.flowWlForm.keyword || undefined
					},
					{ functionName: 'points-optimize-admin' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '加载失败', icon: 'none' });
					return;
				}
				this.flowWlList = (res.data && res.data.list) || [];
				this.flowWlPage.total = Number((res.data && res.data.total) || 0);
				syncOpsListPageSize(this.flowWlPage, res.data);
			} finally {
				this.loading = false;
			}
		},
		searchFlowWhitelist() {
			this.flowWlPage.currentPage = 1;
			return this.loadFlowWhitelist();
		},
		resetFlowWhitelistSearch() {
			this.flowWlForm.keyword = '';
			this.flowWlPage.currentPage = 1;
			return this.loadFlowWhitelist();
		},
		async addFlowWhitelist() {
			const raw = String(this.flowWlForm.ids || '')
				.split(/[\n,，;\s]+/)
				.map((x) => x.trim())
				.filter(Boolean);
			if (!raw.length) {
				uni.showToast({ title: '请输入商户编号', icon: 'none' });
				return;
			}
			this.loading = true;
			try {
				const res = await this.$request(
					'pointsFlowOptimizeWhitelistAdd',
					{ merchantUserIds: raw, remark: this.flowWlForm.remark },
					{ functionName: 'points-optimize-admin' }
				);
				uni.showToast({ title: res.message || '完成', icon: 'none' });
				this.flowWlForm.ids = '';
				await this.loadFlowWhitelist();
			} finally {
				this.loading = false;
			}
		},
		async removeFlowWhitelist(item) {
			const ok = await this.confirmRun(`移出流水优化白名单：${item.name || item.userId}？`);
			if (!ok) return;
			const res = await this.$request(
				'pointsFlowOptimizeWhitelistRemove',
				{ merchantUserId: item.userId || item.id },
				{ functionName: 'points-optimize-admin' }
			);
			uni.showToast({ title: res.message || '完成', icon: 'none' });
			await this.loadFlowWhitelist();
		},
		async loadFlowLogs() {
			this.loading = true;
			try {
				const res = await this.$request(
					'pointsOptimizeLogsList',
					{
						scope: 'flow',
						page: this.flowLogPage.currentPage,
						pageSize: this.flowLogPage.pageSize
					},
					{ functionName: 'points-optimize-admin' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '加载失败', icon: 'none' });
					return;
				}
				this.flowLogList = (res.data && res.data.list) || [];
				this.flowLogPage.total = Number((res.data && res.data.total) || 0);
				syncOpsListPageSize(this.flowLogPage, res.data);
			} finally {
				this.loading = false;
			}
		},
		onFlowLogPageChanged(page) {
			const p = typeof page === 'number' ? page : Number(page?.current || page?.currentPage || page?.page || 1);
			this.flowLogPage.currentPage = Number.isFinite(p) && p > 0 ? p : 1;
			this.loadFlowLogs();
		},
		onFlowLogPageSizeChange(size) {
			let s = 20;
			if (typeof size === 'number' && Number.isFinite(size)) s = size;
			else if (size && typeof size === 'object') {
				s = Number(size.pageSize != null ? size.pageSize : size.size);
			} else {
				s = Number(size);
			}
			this.flowLogPage.pageSize = Number.isFinite(s) && s > 0 ? Math.min(100, s) : 20;
			this.flowLogPage.currentPage = 1;
			this.loadFlowLogs();
		},
		async toggleWhitelist(item) {
			if (item.whitelist) {
				await this.removeWhitelist(
					Object.assign({}, item, { type: 'login', typeLabel: '登录周优化' })
				);
				await this.preview();
			} else {
				const res = await this.$request(
					'pointsOptimizeWhitelistAdd',
					{ merchantUserId: item.userId || item.id, type: 'login' },
					{ functionName: 'points-optimize-admin' }
				);
				uni.showToast({ title: res.message || '完成', icon: 'none' });
				await this.preview();
			}
		},
		async loadLogs() {
			this.loading = true;
			try {
				const payload = {
					page: this.logPage.currentPage,
					pageSize: this.logPage.pageSize,
					scope: 'login'
				};
				if (this.logMerchant) {
					payload.merchantUserId = this.logMerchant.userId;
					payload.merchantDocId = this.logMerchant.id;
				}
				if (this.logActionFilter) payload.action = this.logActionFilter;
				const res = await this.$request(
					'pointsOptimizeLogsList',
					payload,
					{ functionName: 'points-optimize-admin' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '加载失败', icon: 'none' });
					return;
				}
				this.logList = (res.data && res.data.list) || [];
				this.logPage.total = Number((res.data && res.data.total) || 0);
				syncOpsListPageSize(this.logPage, res.data);
			} finally {
				this.loading = false;
			}
		},
		async searchLogsByDevice() {
			const deviceId = String(this.logSearchDevice || '').trim();
			if (!deviceId) {
				uni.showToast({ title: '请输入机具号', icon: 'none' });
				return;
			}
			this.logSearchDevice = deviceId;
			this.loading = true;
			try {
				const res = await this.$request(
					'pointsOptimizeLogsResolve',
					{ deviceId },
					{ functionName: 'points-optimize-admin' }
				);
				if (res.code !== 0) {
					this.logMerchant = null;
					this.logCandidates = [];
					this.logList = [];
					this.logPage.total = 0;
					uni.showToast({ title: res.message || '未找到商户', icon: 'none' });
					return;
				}
				const merchants = (res.data && res.data.merchants) || [];
				this.logCandidates = merchants;
				if (merchants.length === 1) {
					this.logMerchant = merchants[0];
					this.logPage.currentPage = 1;
					await this.loadLogs();
				} else {
					this.logMerchant = null;
					this.logList = [];
					this.logPage.total = 0;
					uni.showToast({ title: '请选择商户', icon: 'none' });
				}
			} catch (e) {
				uni.showToast({ title: '搜索失败', icon: 'none' });
			} finally {
				this.loading = false;
			}
		},
		async pickLogMerchant(m) {
			if (!m) return;
			this.logMerchant = m;
			this.logPage.currentPage = 1;
			await this.loadLogs();
		},
		clearLogSearch() {
			this.logSearchDevice = '';
			this.logMerchant = null;
			this.logCandidates = [];
			this.logActionFilter = '';
			this.logPage.currentPage = 1;
			this.loadLogs();
		},
		safeFilePart(v) {
			return String(v || '')
				.trim()
				.replace(/[\\/:*?"<>|\s]+/g, '_')
				.slice(0, 40) || '未知';
		},
		async exportMerchantLogs() {
			if (!this.logMerchant) {
				uni.showToast({ title: '请先按机具号搜索商户', icon: 'none' });
				return;
			}
			this.logExporting = true;
			try {
				const res = await this.$request(
					'pointsOptimizeLogsExport',
					{
						deviceId: this.logSearchDevice,
						merchantUserId: this.logMerchant.userId,
						merchantDocId: this.logMerchant.id
					},
					{ functionName: 'points-optimize-admin' }
				);
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '导出失败', icon: 'none' });
					return;
				}
				if (res.data && res.data.needPick) {
					this.logCandidates = res.data.merchants || [];
					uni.showToast({ title: '请先选择商户', icon: 'none' });
					return;
				}
				const list = (res.data && res.data.list) || [];
				if (!list.length) {
					uni.showToast({ title: '该商户没有可导出的日志', icon: 'none' });
					return;
				}
				const rows = list.map((item) => ({
					时间: this.fmtTs(item.create_time),
					动作: this.logActionLabel(item.action),
					商户名称: item.merchant_name || this.logMerchant.name || '',
					商户编号: item.merchant_user_id || this.logMerchant.userId || '',
					机具号: item.device_ids || this.logSearchDevice || '',
					优化前: this.formatLogBefore(item),
					优化后: this.formatLogAfter(item),
					优化额: this.formatLogAmount(item),
					周: this.formatLogWeek(item),
					备注: item.remark || item.batch_id || ''
				}));
				const sheet = XLSX.utils.json_to_sheet(rows);
				const book = XLSX.utils.book_new();
				XLSX.utils.book_append_sheet(book, sheet, '任务日志');
				const filename = `积分优化日志_${this.safeFilePart(this.logSearchDevice)}_${this.safeFilePart(this.logMerchant.name)}.xlsx`;
				XLSX.writeFile(book, filename);
				uni.showToast({
					title: res.data && res.data.truncated ? res.message || '已截断导出' : `已导出 ${rows.length} 条`,
					icon: 'none'
				});
			} catch (e) {
				uni.showToast({ title: '导出失败', icon: 'none' });
			} finally {
				this.logExporting = false;
			}
		},
		onLogPageChanged(page) {
			const p = typeof page === 'number' ? page : Number(page?.current || page?.currentPage || page?.page || 1);
			this.logPage.currentPage = Number.isFinite(p) && p > 0 ? p : 1;
			this.loadLogs();
		},
		onLogPageSizeChange(size) {
			let s = 20;
			if (typeof size === 'number' && Number.isFinite(size)) s = size;
			else if (size && typeof size === 'object') {
				s = Number(size.pageSize != null ? size.pageSize : size.size);
			} else {
				s = Number(size);
			}
			this.logPage.pageSize = Number.isFinite(s) && s > 0 ? Math.min(100, s) : 20;
			this.logPage.currentPage = 1;
			this.loadLogs();
		},
		async openSlices(item) {
			const uid = item.userId || item.id;
			this.loading = true;
			try {
				const res = await this.$request('pointsSliceStateList', { merchantUserId: uid }, { functionName: 'points-optimize-admin' });
				if (res.code !== 0) {
					uni.showToast({ title: res.message || '加载失败', icon: 'none' });
					return;
				}
				this.sliceMerchant = (res.data && res.data.merchant) || {};
				this.sliceList = ((res.data && res.data.list) || []).map((s) => ({
					...s,
					optSkip: !!s.optSkip,
					_edit: s.manual != null ? String(s.manual) : String(s.effective)
				}));
				this.$refs.slicePopup && this.$refs.slicePopup.open();
			} finally {
				this.loading = false;
			}
		},
		closeSlices() {
			this.$refs.slicePopup && this.$refs.slicePopup.close();
		},
		async reconcileSlices() {
			const uid = this.sliceMerchant.userId;
			if (!uid) return;
			const res = await this.$request('pointsSliceReconcile', { merchantUserId: uid }, { functionName: 'points-optimize-admin' });
			uni.showToast({
				title: res.code === 0 ? '对账成功' : res.message || '对账失败',
				icon: 'none'
			});
			await this.openSlices({ userId: uid });
		},
		async saveSlice(s) {
			const payload = { sliceId: s.id, amount: s._edit };
			const res = await this.$request('pointsSliceManualSet', payload, { functionName: 'points-optimize-admin' });
			uni.showToast({ title: res.message || '保存成功', icon: 'none' });
			await this.openSlices({ userId: this.sliceMerchant.userId });
		},
		async toggleOptSkip(s) {
			if (!s || s.isClaimed) return;
			const next = !s.optSkip;
			const res = await this.$request(
				'pointsSliceManualSet',
				{ sliceId: s.id, optSkip: next },
				{ functionName: 'points-optimize-admin' }
			);
			if (res.code !== 0) {
				uni.showToast({ title: res.message || '设置失败', icon: 'none' });
				return;
			}
			s.optSkip = next;
			uni.showToast({ title: res.message || '已更新', icon: 'none' });
		}
	}
};
</script>

<style scoped>
.page-wrap {
	padding: 16px;
}
.intro {
	font-size: 12px;
	color: #606266;
	line-height: 1.6;
	margin-bottom: 10px;
}
.switch-bar {
	display: flex;
	align-items: center;
	gap: 8px;
	margin-bottom: 12px;
	font-size: 13px;
}
.switch-bar .on {
	color: #67c23a;
	font-weight: 700;
}
.switch-bar .off {
	color: #f56c6c;
	font-weight: 700;
}
.tab-bar {
	display: flex;
	gap: 16px;
	margin-bottom: 12px;
}
.mode-bar {
	border-bottom: 1px solid #ebeef5;
	padding-bottom: 8px;
	margin-bottom: 14px;
}
.mode-bar .tab-item {
	font-size: 15px;
}
.sub-bar {
	gap: 14px;
	margin-bottom: 10px;
}
.sub-bar .tab-item {
	font-size: 13px;
}
.tab-item {
	font-size: 14px;
	color: #606266;
	padding-bottom: 4px;
	cursor: pointer;
}
.tab-active {
	color: #2979ff;
	border-bottom: 2px solid #2979ff;
	font-weight: 600;
}
.flow-placeholder {
	min-height: 160px;
}
.flow-title {
	font-size: 15px;
	font-weight: 700;
	color: #303133;
	margin-bottom: 8px;
}
.card {
	background: #fff;
	border: 1px solid #ebeef5;
	border-radius: 8px;
	padding: 12px;
}
.row {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
	align-items: center;
	margin-bottom: 10px;
}
.row.end {
	justify-content: flex-end;
	margin-top: 8px;
}
.input {
	height: 32px;
	border: 1px solid #dcdfe6;
	border-radius: 4px;
	padding: 0 8px;
	min-width: 180px;
	font-size: 13px;
}
.input.flex {
	flex: 1;
	min-width: 240px;
}
.hint {
	font-size: 12px;
	color: #909399;
	margin: 6px 0;
}
.tiny {
	font-size: 12px;
	word-break: break-all;
}
.daily-cap-log-table {
	width: 100%;
}
.daily-cap-detail {
	font-size: 12px;
	line-height: 1.45;
	color: #606266;
	word-break: break-word;
	white-space: normal;
	min-width: 360px;
}
.slice-modal {
	width: 720px;
	max-width: 94vw;
	max-height: 86vh;
	background: #fff;
	border-radius: 10px;
	padding: 14px;
}
.slice-title {
	font-size: 16px;
	font-weight: 700;
}
.slice-scroll {
	height: 56vh;
	margin-top: 8px;
}
.slice-month-block {
	margin-bottom: 12px;
	border: 1px solid #dcdfe6;
	border-radius: 8px;
	background: #fafbfc;
	overflow: hidden;
}
.slice-month-head {
	display: flex;
	flex-wrap: wrap;
	align-items: baseline;
	justify-content: space-between;
	gap: 8px;
	padding: 10px 12px;
	background: #eef3fb;
	border-bottom: 1px solid #d9e4f5;
}
.slice-month-title {
	font-size: 14px;
	font-weight: 700;
	color: #1f2d3d;
}
.slice-month-sum {
	font-size: 12px;
	color: #606266;
}
.slice-row {
	border-bottom: 1px solid #ebeef5;
	padding: 8px 12px;
	font-size: 12px;
	color: #606266;
	background: #fff;
}
.slice-month-block .slice-row:last-child {
	border-bottom: none;
}
.slice-meta {
	display: block;
	font-weight: 600;
	color: #303133;
	margin-bottom: 4px;
}
.slice-edit {
	display: flex;
	gap: 6px;
	margin-top: 6px;
	align-items: center;
	flex-wrap: wrap;
}
.slice-amt {
	min-width: 100px;
	width: 110px;
}
.opt-skip-label {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	font-size: 12px;
	color: #606266;
	margin-left: 4px;
	cursor: pointer;
}
.op-btns {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 8px;
}
.op-btns button {
	margin: 0;
}
.picker {
	height: 32px;
	line-height: 32px;
	padding: 0 10px;
	border: 1px solid #dcdfe6;
	border-radius: 4px;
	font-size: 13px;
	color: #606266;
	background: #fff;
}
.chk {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	font-size: 13px;
	color: #606266;
}
.tag-on {
	color: #67c23a;
	font-weight: 600;
}
.tag-off {
	color: #909399;
}
</style>
