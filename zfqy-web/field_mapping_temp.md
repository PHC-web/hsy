# 星驿付对接字段映射（H5 额度充值）

> 环境：正式 `https://yyfsvxm.postar.cn`  
> 机构号 `agetId`：`61000000549205`  
> 商户号 `custId`：`60000011028239`  
> 对接公钥：已提供（PEM 包装后写入 `pay.config.json`）  
> 首批接口：JSAPI 支付；随后异步通知 / 查单 / 退款

---

## 1. JSAPI 支付 `POST /yyfsevr/order/pay`

### 请求参数映射

| 接口字段 | 系统字段 / 取值 | 类型 | 必填 | 说明 |
|----------|-----------------|------|------|------|
| agetId | 配置 `XY_PAY_AGET_ID` | string | 是 | 机构号 61000000549205 |
| custId | 配置 `XY_PAY_CUST_ID` | string | 是 | 商户号 60000011028239 |
| orderNo | `orderNo`（现有 `H5R…`） | string | 是 | 我方三方单号，唯一；≤50，数字字母 |
| txamt | `payFeeFen` → String | string | 是 | 金额，单位分；由套餐差价元×100 |
| openid | `merchant.wx_openid` | string | 是 | 当前公众号下 openid |
| payWay | 固定 `"1"` | string | 是 | 1=微信 |
| ip | `event.context.CLIENTIP` | string | 是 | 消费者公网 IP，须真实 |
| wxAppid | 固定 `wxeeb5a3a25894c4e1` | string | 是 | Excel 已填公众号 AppID；须完成星驿付侧绑定 |
| traType | 固定 `"5"` | string | 否 | 5=公众号（H5 微信内） |
| title | ``额度充值-${pkg.title}`` | string | 否 | ≤64 字符 |
| asyncNotify | `https://huishouying.zhifan.work/xingyi-async-notify/trade` | string | 否 | Excel「交易异步通知地址」；已报备则直接用 |
| timeStamp | `yyyyMMddHHmmss` | string | 是 | 当前时间 |
| version | 固定 `"1.0.0"` | string | 是 | |
| sign | RSA 签名结果 | string | 是 | 参数 ASCII 排序 → SHA256 → RSA 公钥加密 |

### 响应参数映射

| 接口字段 | 系统字段 | 类型 | 说明 |
|----------|----------|------|------|
| code | — | string | `000000` 表示预下单成功 |
| msg | 错误提示 | string | 失败原因 |
| data.threeOrderNo | 存订单 `out_trade_no` / 三方单号 | string | 一般即我方 orderNo |
| data.orderNo | 存 `provider_order_no`（星驿付平台单号） | string | 退款/查单用 |
| data.prePayId | 对应微信 prepay_id | string | |
| data.jsapiAppid | `wxPayParams.appId` | string | 前端调起支付 |
| data.jsapiTimestamp | `wxPayParams.timeStamp` | string | |
| data.jsapiNoncestr | `wxPayParams.nonceStr` | string | |
| data.jsapiPackage | `wxPayParams.package` | string | 形如 `prepay_id=…` |
| data.jsapiSignType | `wxPayParams.signType` | string | |
| data.jsapiPaySign | `wxPayParams.paySign` | string | |
| data.actualPayAmt | 实付分（核对用） | string | 单位分 |

### 特殊转换

- 金额：系统内部元（`payAmount`）→ 接口分（`String(Math.round(payAmount * 100))`）
- 前端仍调用 `WeixinJSBridge.invoke('getBrandWCPayRequest', wxPayParams)`；字段名与现网一致，仅来源改为星驿付返回值
- 订单 `provider`：由 `wxpay` 改为 `xypay`（或并存字段 `pay_channel: 'xypay'`）；`provider_pay_type` 仍为 `jsapi`
- `custom.wx_pay_profile` / `wx_pay_mchid`：改为记录 `xypay` + `custId`

---

## 2. 交易异步通知（支付成功）

### 通知字段 → 系统

| 接口字段 | 系统字段 | 说明 |
|----------|----------|------|
| THREE_ORDER_NO | `order_no` / `out_trade_no` | 我方单号 |
| ORDER_NO | `provider_order_no` | 星驿付平台单号 |
| T_PAY_NO | `transaction_id` | 微信官方单号 |
| TXAMT | 与 `total_fee` 核对 | 分；退款为负 |
| ORDER_STATUS | 业务分支 | `1`=支付成功；`4`=退款成功；`5`=退款中 |
| OPEN_ID | 核对 openid | |
| PAY_CHANNEL | 存通道 | `2`=微信 |

### 处理约定

- 验签：去 `sign` → ASCII 排序拼接 → SHA256 → RSA 公钥解密比对
- 幂等：Redis `xypay:notify:{ORDER_NO}` 24h（项目已有 Redis 可复用）
- 支付成功：走现有 `applyRechargeByOrder`
- 成功响应必须：`{"rspCod":"000000","rspMsg":"success"}`
- 通知 URL 须国通运营报备；正式环境接口里要传**报备后的映射地址**（若运营有要求）

正式交易异步通知地址（Excel 已填）：  
`https://huishouying.zhifan.work/xingyi-async-notify/trade`  

实现时：该域名需反代/转发到 uniCloud 云函数里的星驿付通知处理逻辑（或在该路径上直接承接验签与入账）。

---

## 3. 订单查询 `POST /yyfsevr/order/orderQuery`（补偿）

| 接口字段 | 系统字段 | 说明 |
|----------|----------|------|
| orderNo / 平台单号 | 我方或星驿付单号 | 与文档三选一规则对齐 |
| 查询成功且已支付 | `applyRechargeByOrder` | 对齐现有 `h5RechargeConfirm` / 管理端补单 |

---

## 4. 退款 `POST /yyfsevr/order/refund`（若充值退款也切星驿付）

| 接口字段 | 系统字段 | 说明 |
|----------|----------|------|
| orderNo | 新退款单号 | 不可与支付单号相同 |
| reOrderNo / oldTOrderNo | 原星驿付单号 / 原三方单号 | 三选一 |
| refundAmount | 退款分 | |
| tag | 固定 `"2"` | 微信 |
| asyncNotifyUrl | 同报备通知地址 | |

> **已确认：充值退款不走星驿付**，仍用现有微信充值商户号（`WX_PAY_RECHARGE_*`）原路退。本表退款接口本期不实现。

---

## 5. 配置项（拟写入 `pay.config.json` + 业务参数）

| 配置键 | 值 |
|--------|-----|
| XY_PAY_ENV | `prod` |
| XY_PAY_BASE_URL | `https://yyfsvxm.postar.cn` |
| XY_PAY_AGET_ID | `61000000549205` |
| XY_PAY_CUST_ID | `60000011028239` |
| XY_PAY_PUBLIC_KEY | 已提供公钥（补 PEM 头尾） |
| XY_PAY_NOTIFY_URL | `https://huishouying.zhifan.work/xingyi-async-notify/trade` |
| XY_PAY_WX_APPID | `wxeeb5a3a25894c4e1` |

### 业务参数切换（后台「参数配置」）

| 参数 | 说明 |
|------|------|
| `wxPayMch.recharge` | 现有：选哪个微信商户号收款（帆帆/志帆） |
| **新增** `rechargePayChannel` | `wechat` = 直连微信 JSAPI；`xypay` = 星驿付 JSAPI。默认建议先 `wechat`，切流时改为 `xypay` |

退款、提现逻辑不变：退款继续按原充值订单所属微信商户退；提现仍走志帆。

### Excel 其它相关项

| 项 | 值 |
|----|-----|
| 机构名称 | 广州市志帆科技信息有限公司 |
| 生产 IP 白名单 | `47.92.132.2,47.92.152.34,47.92.87.58,47.92.207.183,8.142.185.204` |
| 交易异步通知 | `https://huishouying.zhifan.work/xingyi-async-notify/trade` |
| 支付授权地址1/2 | Excel 现为「无」→ 公众号 JSAPI 建议补上 H5 充值页目录 |
| 小程序 appid | 无（本次走公众号，可暂不配） |

---

## 6. 已确认 / 仍待确认

### 已确认
1. AppID：`wxeeb5a3a25894c4e1`（星驿付侧**已绑定**）
2. 充值：保留微信直连 + 星驿付，后台参数可切换
3. 充值退款：不走星驿付，走现有微信商户号
4. 交易通知 URL：`https://huishouying.zhifan.work/xingyi-async-notify/trade`
5. 机构号：`61000000549205`；商户号：`60000011028239`
6. H5 充值页（代码 + 线上访问）：
   - 路由：`/pages/h5/recharge/index`（`manifest.json` 为 **hash** 模式，`base: "./"`）
   - 线上域名（此前提现页截图同站）：`hsysys.zhifan.work`
   - 完整地址形态：`https://hsysys.zhifan.work/#/pages/h5/recharge/index`
   - **支付授权目录建议配**：`https://hsysys.zhifan.work/`（hash 路由下微信只校验域名路径，不看 `#` 后；Excel 里授权地址目前是「无」，需补）
