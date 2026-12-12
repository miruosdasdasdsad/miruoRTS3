# 棱镜指挥 / PRISM COMMAND

纯 JavaScript 编写的浏览器即时战略游戏，采用独立能量核心经济、平面几何战场、战争迷雾与地图编辑器，无第三方依赖或构建步骤。

## 本地运行

需要 Node.js。在仓库根目录执行：

```sh
cd prism-rts
npm start
```

在浏览器打开 <http://localhost:4173/>，或在 Windows 中双击 `prism-rts/start.cmd`。

## Android 平板

安装「碎片战争打包器」后，可以在平板上直接把内置游戏或源码 ZIP 打成 APK 并安装，支持全程断网。[查看打包与安装指南](prism-rts/android/README.md)。

在 `prism-rts/` 运行 `npm run apk` 导出离线 APK，连接并授权平板后可运行 `npm run apk:install` 打包、覆盖安装并启动游戏。网页版本的运行方式保持不变。

## 验证

在 `prism-rts` 目录执行：

```sh
npm test
npm run check
```

## 项目内容

- [游戏说明与操作指南](prism-rts/README.md)
- [经济与生产机制设计](能量核心%20RTS%20经济与生产机制简案.md)
- `prism-rts/dist/`：直接运行的游戏源码与静态页面。
- `prism-rts/tests/`：游戏规则与交互测试。
- `prism-rts/scripts/`：数值平衡审计工具。
