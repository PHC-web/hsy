### 异步通知实现示例

#### 步骤1：创建Controller

```java
@Slf4j
@RestController
@RequestMapping("/api/pay")
public class PayNotifyController {

    @Value("${xypay.publicKey}")
    private String publicKey;
    
    @Autowired
    private StringRedisTemplate redisTemplate;
    
    @PostMapping("/notify")
    public Map<String, String> receiveNotify(@RequestBody Map<String, Object> params) {
        log.info("收到异步通知: {}", params);
        
        try {
            // 1. 验证签名
            if (!verifySign(params, publicKey)) {
                log.error("签名验证失败");
                throw new RuntimeException("签名验证失败");
            }
            
            // 2. 幂等性校验
            String orderNo = (String) params.get("ORDER_NO");
            if (checkIdempotent(orderNo)) {
                log.info("重复通知，已处理: {}", orderNo);
                return buildSuccessResponse();
            }
            
            // 3. 业务处理
            processNotify(params);
            
            // 4. 返回成功响应
            return buildSuccessResponse();
            
        } catch (Exception e) {
            log.error("处理异步通知异常", e);
            throw new RuntimeException("处理失败");
        }
    }
    
    private Map<String, String> buildSuccessResponse() {
        Map<String, String> response = new HashMap<>();
        response.put("rspCod", "000000");
        response.put("rspMsg", "success");
        return response;
    }
}
```

#### 步骤2：实现签名验证

```java
private boolean verifySign(Map<String, Object> params, String publicKey) {
    String sign = (String) params.get("sign");
    if (StringUtils.isEmpty(sign)) {
        return false;
    }
    
    // 移除sign参数
    Map<String, Object> signParams = new HashMap<>(params);
    signParams.remove("sign");
    
    // 按ASCII升序排序并拼接
    TreeMap<String, Object> sortedParams = new TreeMap<>(signParams);
    StringBuilder sb = new StringBuilder();
    for (Map.Entry<String, Object> entry : sortedParams.entrySet()) {
        if (entry.getValue() == null) continue;
        sb.append(entry.getKey()).append("=").append(entry.getValue()).append("&");
    }
    String signStr = sb.length() > 0 ? sb.substring(0, sb.length() - 1) : "";
    
    // SHA256哈希
    String sha256Str = DigestUtils.sha256Hex(signStr);
    
    // RSA公钥解密签名并比对
    String decryptedSign = rsaDecrypt(sign, publicKey);
    return sha256Str.equals(decryptedSign);
}
```

#### 步骤3：实现幂等性校验

```java
private boolean checkIdempotent(String orderNo) {
    String key = "xypay:notify:" + orderNo;
    Boolean success = redisTemplate.opsForValue()
        .setIfAbsent(key, "1", 24, TimeUnit.HOURS);
    return !Boolean.TRUE.equals(success);
}
```

#### 步骤4：实现业务处理

```java
private void processNotify(Map<String, Object> params) {
    String orderNo = (String) params.get("ORDER_NO");
    String orderStatus = (String) params.get("ORDER_STATUS");
    
    switch (orderStatus) {
        case "1":  // 支付成功
            orderService.handlePaySuccess(orderNo, params);
            break;
        case "4":  // 退款成功
            orderService.handleRefundSuccess(orderNo, params);
            break;
        case "5":  // 退款中
            orderService.handleRefundProcessing(orderNo, params);
            break;
        default:
            log.warn("未知订单状态: {}", orderStatus);
    }
}
```

---

### 完整验签工具类

```java
import org.apache.commons.codec.digest.DigestUtils;
import org.apache.commons.lang3.StringUtils;
import javax.crypto.Cipher;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.*;

public class XyPaySignUtil {

    /**
     * 验证异步通知签名
     * @param params 通知参数（包含sign）
     * @param publicKey RSA公钥（Base64编码）
     * @return 验证结果
     */
    public static boolean verifySign(Map<String, Object> params, String publicKey) {
        String sign = (String) params.get("sign");
        if (StringUtils.isEmpty(sign)) {
            return false;
        }
        
        // 1. 移除sign参数
        Map<String, Object> signParams = new HashMap<>(params);
        signParams.remove("sign");
        
        // 2. 构建待签名字符串
        String signStr = buildSignString(signParams);
        
        // 3. SHA256哈希
        String sha256Str = DigestUtils.sha256Hex(signStr);
        
        // 4. RSA解密签名并比对
        try {
            String decryptedSign = rsaDecrypt(sign, publicKey);
            return sha256Str.equals(decryptedSign);
        } catch (Exception e) {
            return false;
        }
    }
    
    /**
     * 构建待签名字符串
     */
    private static String buildSignString(Map<String, Object> params) {
        TreeMap<String, Object> sortedParams = new TreeMap<>(params);
        StringBuilder sb = new StringBuilder();
        
        for (Map.Entry<String, Object> entry : sortedParams.entrySet()) {
            if (entry.getValue() == null) continue;
            sb.append(entry.getKey()).append("=").append(entry.getValue()).append("&");
        }
        
        return sb.length() > 0 ? sb.substring(0, sb.length() - 1) : "";
    }
    
    /**
     * RSA公钥解密
     */
    private static String rsaDecrypt(String data, String publicKey) throws Exception {
        byte[] keyBytes = Base64.getDecoder().decode(publicKey);
        X509EncodedKeySpec keySpec = new X509EncodedKeySpec(keyBytes);
        KeyFactory keyFactory = KeyFactory.getInstance("RSA");
        PublicKey pubKey = keyFactory.generatePublic(keySpec);
        
        Cipher cipher = Cipher.getInstance("RSA");
        cipher.init(Cipher.DECRYPT_MODE, pubKey);
        
        byte[] dataBytes = Base64.getDecoder().decode(data);
        byte[] decrypted = cipher.doFinal(dataBytes);
        
        return new String(decrypted);
    }
}
```

### 使用示例

```java
@PostMapping("/notify")
public Map<String, String> receiveNotify(@RequestBody Map<String, Object> params) {
    // 验证签名
    boolean valid = XyPaySignUtil.verifySign(params, publicKey);
    if (!valid) {
        throw new RuntimeException("签名验证失败");
    }
    
    // 处理业务...
    
    return buildSuccessResponse();
}
```

### 注意事项

1. **公钥格式**：应为Base64编码的X509格式公钥
2. **解密模式**：使用`Cipher.DECRYPT_MODE`进行解密
3. **异常处理**：解密过程可能抛出异常，需妥善处理