# 碎片战争 · Android 平板

## 用平板直接下载

1. 登录 GitHub，打开 [Android APK 工作流](https://github.com/miruosdasdasdsad/miruoRTS3/actions/workflows/android-apk.yml)。选择最近一次成功的运行，或在工作流进入 `main` 后点 **Run workflow** 重新打包。
2. 点击运行摘要中的 **下载《碎片战争》APK**，也可在 **Artifacts** 里点单个 APK。文件保留 30 天。
3. 在平板的「下载」目录打开 APK，按系统提示确认安装。如果系统询问，仅在核实文件来源后允许当前下载应用安装。游戏可离线启动。

工作流会在 `main` 或 `build/android-*` 分支的游戏源码、Android 文件、打包命令或工作流变动时运行。它先执行语法检查和测试，再签名、校验并上传 APK。手动选择的分支自身也需要包含工作流文件。手动运行时默认勾选 Android 15 模拟器验证，可以取消以节省时间。打包开发分支 `build/android-*` 总是执行该验证，推送到主分支时走快速打包流程。

| 文件 | 桌面名称 | 更新方式 |
| --- | --- | --- |
| `PrismRTS.apk` | 碎片战争 | 在本地或配置签名后的主分支生成。使用原密钥签名可以保留应用数据覆盖安装。 |
| `PrismRTS-preview.apk` | 碎片战争·预览 | 非主分支或主分支未配置签名时生成。每次使用临时密钥，独立包名可与普通版共存。再次试装预览版前需先导出所需数据，卸载旧预览版会删除其数据。 |

## 本地一条命令

在 `prism-rts/` 下执行。需要 Node.js 24、JDK 21（命令行可以运行 `java`、`javac`、`jar`、`keytool`）及 Android SDK。将 `ANDROID_HOME` 指向 SDK 根目录。若缺少 SDK 组件，可用 Android Studio 的 SDK 管理器或以下命令安装。

```sh
sdkmanager "platforms;android-35" "build-tools;35.0.0" "platform-tools"
npm run apk
```

生成的文件位于 `android/out/PrismRTS.apk`。打包脚本使用 Android SDK 和 JDK，直接把 `dist/` 作为只读资源收进 APK，不需要 npm 依赖或 Gradle。

连接已授权 USB 调试或已配对无线调试的平板后，执行 `npm run apk:install` 即可完成检查、测试、打包、安装和启动。多台设备同时连接时，用 `adb devices -l` 查看序列号并设置环境变量 `ANDROID_SERIAL`。脚本只对选中的单台在线设备执行 `adb install -r`，不会自动卸载应用。设备未连接时仍会保留已验证的 APK。

## 保持开发签名一致

- 首次本地打包会创建用户主目录下的 `.android/prism-tablet.p12`，别名为 `prism`，使用 Android 常见的开发口令 `android`。仅用于内部试装。请私下备份密钥，勿提交、公开分享或用于正式发布。
- 换机器时可以将备份放回上述路径，或用 `PRISM_KEYSTORE` 和 `PRISM_STORE_PASSWORD` 指定已有 PKCS#12 文件及密码。密钥条目别名须为 `prism`，条目密码与文件密码相同。脚本不会自动替换指定的密钥。
- 主分支持续打包时，可在仓库 **Settings → Secrets and variables → Actions** 添加两个仓库机密。将上述签名文件的 Base64 内容存为 `PRISM_KEYSTORE_BASE64`，密码存为 `PRISM_STORE_PASSWORD`。仅配置其中一项会导致构建停止。不要把私钥、Base64 或密码写入工作流文件或日志。
- 应用包名为 `com.miruo.prismrts`。版本号取自 `package.json` 并附加自 2025 年起的 UTC 秒数。若遇到签名冲突，请先找回原密钥，避免丢失已有地图、配置和对局报告。

## 运行与验证

支持 Android 8.0 及以上版本，请使用更新过的系统 WebView。应用不请求网络或存储权限，横屏打开战场。战场和数值实验室共享应用内本地存储。打开实验室会暂停对局，按系统返回键可以回到原战场。切到后台后若系统回收进程，当前对局会重置。通过系统文件选择器导入和导出 JSON，单次导出上限为 4 MiB。

打包后建议离线启动一局，进入数值实验室后返回并继续作战，导出一份配置 JSON 并重新导入，再用相同签名的新版覆盖安装检查本地配置。网页验证仍按项目原有方式运行。
