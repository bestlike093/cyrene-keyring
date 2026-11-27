# cyrene-keyring 设计草案 v0.1

> 本机钥匙环：把密码、TOTP、API Key、安全笔记收进一个加密库，用 Windows Hello 看门，给 Agent 分级的取用权限。
> 状态：设计稿，尚未开始实现。

## 1. 定位

一个桌面端的小钥匙串。打开要过 Windows Hello，关掉就锁回去。

面向的场景是「我自己的机器 + 昔涟要帮我操作一些需要凭据的事」，不做多人共享，不做云端。

### 做

- 四类条目：密码、TOTP、API Key、安全笔记
- 一个面板：搜索、分组、复制、查看、编辑
- 一套加密：整库加密，单条不单独落盘
- 一套备份：加密导出 / 导入，跨设备迁移
- Windows Hello 门禁，可选主密码兜底
- Agent 分级取用：只给面板 / 询问后读 / 永久可读，取用留审计，明文不进对话

### 不做

- 浏览器自动填充（Cyrene 不是浏览器扩展）
- 云同步、多设备实时同步
- 团队共享、权限管理
- 泄露检测、密码强度榜单

## 2. 条目模型

公共字段：

```json
{
  "id": "uuid",
  "type": "password | totp | api_key | note",
  "title": "显示名",
  "group": "分组，可空",
  "tags": ["dev"],
  "note": "备注",
  "createdAt": 0,
  "updatedAt": 0,
  "usedAt": 0
}
```

按类型追加：

| type | 字段 |
| --- | --- |
| `password` | `username`、`password`、`url` |
| `totp` | `secret`、`digits`、`period`、`algorithm`、`issuer`、`account` |
| `api_key` | `key`、`service`、`scope` |
| `note` | `body` |

TOTP 沿用 `cyrene-totp` 已经验证过的实现，直接搬 `totp.cjs`。

## 3. 加密与解锁

### 3.1 密钥分层

```
主密码 ──scrypt(N=2^17, r=8, p=1)──> KEK (32B)
                                      │
随机 DEK (32B) ──AES-256-GCM 包裹──────┘  存盘：wrappedKey
                                      │
条目库 ──AES-256-GCM(DEK)──────────────> entries.enc
```

- KEK 只用于包裹 DEK，不直接加密数据；换主密码只需重新包裹 DEK
- 每次保存用新的 IV；AAD 覆盖 `magic | version | entryCount | updatedAt`
- 库文件结构：`{ magic, version, kdf, wrappedKey, iv, tag, ciphertext, digest }`

### 3.2 Windows Hello 的角色

这里要说实话。

`UserConsentVerifier` 只回一个结果：通过 / 没通过 / 重试次数用完。它不提供任何密钥材料，程序拿不到指纹、PIN 或 TPM 派生的密钥。

所以实际结构是：

```
Hello 通过 ──> 允许读取 DPAPI 保护的 KEK 副本 ──> 解开 DEK ──> 读库
```

Hello 是门禁，DPAPI 是锁，TPM 在 DPAPI 背后。三层各管一段：

| 层 | 管什么 | 挡得住 | 挡不住 |
| --- | --- | --- | --- |
| Hello | 人是否在场 | 别人趁你离开点开面板 | 拿到你 Windows 会话的恶意程序 |
| DPAPI | 数据只在这台机器这个账户下可解 | 拷走文件到别的机器 | 同一账户下的进程 |
| 主密码（可选） | 知道口令才能解 | 同账户下的静默读取 | 键盘记录 |

要做「Hello 本身参与解密」，需要 TPM 的 `NCryptProtectSecret` 加生物识别保护描述符，那是 native 模块的活，插件层够不着。这份设计不假装能做到。

### 3.3 两种解锁模式

| | 模式 A · 便捷（默认） | 模式 B · 严格 |
| --- | --- | --- |
| 日常解锁 | Hello 通过即可 | Hello + 主密码 |
| KEK 的 DPAPI 副本 | 存 | 不存 |
| 换 Windows 账户 | 需要导出文件 + 主密码 | 需要导出文件 + 主密码 |
| 同账户下的恶意进程 | 可以绕过 | 需要主密码 |
| 忘记主密码 | 仍可用 Hello 进入并重设 | 数据丢失 |

模式 A 的体验是「按一下指纹就开了」，模式 B 是「按指纹再输一次口令」。默认 A，可以在设置里切到 B。

无论哪种模式，主密码都必须设置一次，用来生成 KEK 和导出备份；模式 A 只是把 KEK 额外用 DPAPI 存了一份。

### 3.4 解锁状态机

```
locked
  │ 打开面板
  ▼
verifying ──Hello 通过──> unlocked ──5 分钟无操作──> locked
  │                          │
  │ Hello 不可用 / 拒绝        │ 系统锁屏 / Cyrene 退出
  ▼                          ▼
password ──口令正确──> unlocked
  │
  │ 连续 5 次错误
  ▼
cooldown（指数退避，最长 5 分钟）
```

- Hello 连续失败 3 次 → 自动切到主密码
- 主密码连续失败 5 次 → 冷却，冷却时间记审计
- 解锁后内存里只留 DEK；锁定时立即清零并丢弃引用
- 监听 `powerMonitor` 的 `lock-screen` / `suspend`，立即锁

### 3.5 敏感操作二次验证

以下操作不跟随会话，每次重新 Hello：

- 查看或复制密码明文
- 导出备份
- Agent 读取 `password` 或 `api_key` 类条目
- 修改主密码

TOTP 不触发二次验证（30 秒就过期，风险低），但仍记审计。

## 4. Windows Hello 接入

### 4.1 调用链

```
面板 ──IPC: hello-verify──> 插件主进程
                              │  spawn powershell -File hello.ps1
                              ▼
                    UserConsentVerifier.RequestVerificationAsync
                              │  系统原生对话框（PIN / 指纹 / 人脸）
                              ▼
                    返回 UserConsentVerificationResult
```

### 4.2 hello.ps1 要点

- `Add-Type -AssemblyName System.Runtime.WindowsRuntime`
- 通过 `WindowsRuntimeSystemExtensions.AsTask` 等待 `IAsyncOperation`
- 先 `CheckAvailabilityAsync`，不可用直接返回原因，不弹窗
- 再 `RequestVerificationAsync("解锁钥匙环")`
- 只输出枚举名，不输出任何用户数据
- 超时 60 秒，超时按「未通过」处理

### 4.3 返回码映射

| 枚举 | 含义 | 处理 |
| --- | --- | --- |
| `Verified` | 通过 | 放行 |
| `DeviceNotPresent` | 没有可用的验证方式 | 切主密码 |
| `NotConfiguredForUser` | 用户没配 Hello | 切主密码 |
| `DisabledByPolicy` | 组策略禁用 | 切主密码 |
| `DeviceBusy` | 设备忙 | 提示稍后重试 |
| `RetriesExhausted` | 重试次数用完 | 切主密码并记审计 |
| `Canceled` | 用户取消 | 留在锁屏页 |

### 4.4 已知坑

- 管理员权限运行时，Hello 对话框偶尔弹不出来，需要实测
- 远程桌面会话下通常不可用，正好当作安全特性
- 无 Hello 的机器必须能退回主密码，不能把用户锁在外面

## 5. Agent 取用分级

### 5.1 密码类条目的三种授权模式

每条独立设置，默认 `panel-only`。

| 模式 | Agent 能做什么 | 审计 |
| --- | --- | --- |
| `panel-only` 只给面板 | 完全不可读，调用直接拒绝 | 记录一次拒绝 |
| `ask` 询问后读 | 每次调用弹确认，用户同意才继续 | 记录同意或拒绝 |
| `always` 永久可读 | 直接可用，不再逐次询问 | 每次记录 |

切换模式本身要过二次 Hello，并且记审计。

### 5.2 明文不进对话

工具返回值会进入对话上下文，并留在聊天记录里。所以取密码的工具**不返回明文**，只返回动作结果：

| 动作 | 返回给 Agent 的内容 |
| --- | --- |
| 填入页面 | 「已填入当前页面的密码框」 |
| 复制到剪贴板 | 「已复制到剪贴板，30 秒后自动清除」 |
| 无法送达 | 「目标位置不可用，请让用户在面板里复制」 |

明文只在主进程内存里流转：解密 → 注入或写剪贴板 → 丢弃。不经过 IPC 返回值，不写日志，不进审计。审计记的是条目 id、时间、动作类型和理由，永远没有明文。

这样昔涟能帮你完成登录动作，但它自己和聊天记录都碰不到那个密码。

### 5.3 其它类型

| 类型 | 默认 | 说明 |
| --- | --- | --- |
| `totp` | 允许 | `confirm: "SHOW"` + `reason`，已有实现 |
| `api_key` | 允许但限用途 | 需要声明用途，只返回给对应插件 |
| `note` | `panel-only` | 同密码，可单独改 |

### 5.4 通用约束

- Agent 永远拿不到整库，也拿不到 DEK
- 面板里可一键「暂停 Agent 取用 30 分钟」
- 所有取用写审计，保留 200 条，可在面板里翻

## 6. 从旧插件迁移

### 6.1 实测到的旧存储结构

| 插件 | 文件 | 结构 |
| --- | --- | --- |
| `cyrene-vault` | `vault.json` | 以用户自取的名字为键，每条 `{ v, len, created, updated }`，`v` 是独立密文 |
| `gh-vault` | `githubToken.json` | `{ v, enc, data, label, updatedAt }`，单值信封 |
| `bdpan-vault` | `bdpanApiKey.json` | `{ v, enc, data, label, updatedAt }`，单值信封 |
| `cyrene-totp` | `totpEntries.json` | `{ v, enc, data, updatedAt }`，列表信封 |
| `mail-send` | 无独立文件 | 配置在 `app-settings.json` 里 |

关键约束：这些密文都是 `safeStorage` 加密的，只有 Cyrene 主进程能解。迁移必须在插件运行时做，外部脚本解不开。

### 6.2 迁移映射

| 来源 | 目标 type | 处理 |
| --- | --- | --- |
| `cyrene-vault` 的每条 | 由用户逐条指定 | 键名转 `title`，值转 `password` 或 `key` 或 `note`，迁移时弹一个确认列表 |
| `gh-vault` | `api_key` | `service: "github"`，`label` 转 `title` |
| `bdpan-vault` | `api_key` | `service: "baidu-netdisk"` |
| `cyrene-totp` 的列表 | `totp` | 字段直接映射 |
| `app-settings.json` 的 SMTP 段 | `password` + `api_key` | 主机/账号转元数据，授权码转 `password` |

`cyrene-vault` 的键名是自由文本，机器猜不出哪条是密码、哪条是 API Key，所以第一次迁移必须让人过一遍。

### 6.3 迁移原则

1. 迁移前把每个旧文件复制一份到 `plugin-backup/keyring-migration-<时间>/`
2. 只读旧文件，迁移过程中不删不改
3. 幂等：按 `source + sourceKey` 记录已迁移项，重复运行只补新增
4. 旧插件保留只读，不自动停用；用户确认无误后再自己决定要不要关
5. 迁移结果给一份清单：成功几条、跳过几条、失败几条及原因

## 7. 分阶段

| 阶段 | 内容 | 产出 |
| --- | --- | --- |
| P0 | 外壳 + 加密库 + 面板 + 迁移 | 能存、能看、能把旧数据搬进来 |
| P1 | Windows Hello 门禁 + 自动锁 | 打开要验人，离开自动锁 |
| P2 | 主密码 + 恢复码 + 导出导入 | 能跨设备，忘密码有退路 |
| P3 | Agent 分级 + 审计细化 | 昔涟能取什么、取过什么一目了然 |

P0 完成之前不碰 Hello，避免把两件不确定的事叠在一起。

## 8. 已定事项

| 问题 | 结论 |
| --- | --- |
| 默认解锁模式 | 模式 A，Hello 通过即可；设置里可切 B |
| 密码类 Agent 读取 | 每条三选一：`panel-only` / `ask` / `always`，默认 `panel-only` |
| 明文边界 | 工具不返回明文，只返回动作结果；审计不含明文 |
| 迁移后旧插件 | 保留只读，不自动停用 |
| 插件 id | `cyrene-keyring`，面板标题「钥匙环」，副标题用 `pass` |
