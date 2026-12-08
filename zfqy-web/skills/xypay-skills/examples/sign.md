## 签名算法示例

### 签名流程
1. 将所有参数（包括`timeStamp`和`version`，不含`sign`）按key的ASCII值升序排序
2. 拼接格式：`key1=value1&key2=value2&key3=value3`
3. value为JSON对象时，转为JSON字符串再拼接
4. null值不参与拼接，空字符串需要拼接
5. 对拼接字符串进行SHA256哈希（结果为小写）
6. 使用RSA公钥对哈希值加密，得到sign

### 签名示例
```java
// 1. 参数排序并拼接
TreeMap<String, Object> params = new TreeMap<>();
params.put("agetId", "xxx");
params.put("custId", "xxx");
params.put("orderNo", "xxx");
params.put("timeStamp", "20251023092824");
params.put("version", "1.0.0");

// 2. 拼接字符串
StringBuilder sb = new StringBuilder();
for (String key : params.keySet()) {
    if (params.get(key) == null) continue;
    sb.append(key).append("=").append(params.get(key)).append("&");
}
String signStr = sb.substring(0, sb.length() - 1);

// 3. SHA256哈希
String sha256Str = SHA256.getSHA256(signStr);

// 4. RSA加密
String sign = RSAUtil.encrypt(publicKey, sha256Str);
```



## 注意事项

### 测试环境规范
- 必须使用小于0.1元的小金额测试
- 支付当日必须完成退款
- 禁止用于生产业务

### 退款规则
- 需支付成功10秒后才能退款
- 同一订单多次退款需相隔1分钟
- 每秒最大退款频率10次
- 支付宝每日23:54-00:00不支持退款

### 签名验证失败排查
1. 检查公钥是否正确（机构号与公钥一一对应）
2. 检查参数排序是否为ASCII升序（区分大小写）
3. null值不拼接，空字符串需要拼接
4. JSON对象value需转为字符串再拼接

## 代码实现参考

### Java签名工具类
```java
public class SignUtil {
    
    public static String generateSign(Map<String, Object> params, String publicKey) {
        // 1. 排序并拼接
        TreeMap<String, Object> sortedParams = new TreeMap<>(params);
        StringBuilder sb = new StringBuilder();
        
        for (Map.Entry<String, Object> entry : sortedParams.entrySet()) {
            if (entry.getValue() == null) continue;
            
            String valueStr;
            if (entry.getValue() instanceof String || 
                entry.getValue() instanceof Number ||
                entry.getValue() instanceof Boolean) {
                valueStr = entry.getValue().toString();
            } else {
                valueStr = JSON.toJSONString(entry.getValue());
            }
            
            sb.append(entry.getKey()).append("=").append(valueStr).append("&");
        }
        
        String signStr = sb.substring(0, sb.length() - 1);
        
        // 2. SHA256
        String sha256Str = sha256(signStr);
        
        // 3. RSA加密
        return rsaEncrypt(publicKey, sha256Str);
    }
}
```