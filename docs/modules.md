# 模块索引

> 本文件由源码派生，**每个模块一行**：路径 ↔ 职责 ↔ 对外导出 ↔ 依赖 ↔ 相关测试。
> 机器可读版本：[index.json](./index.json)；工具参考：[tools.md](./tools.md)；错误码：[errors.md](./errors.md)。

## 怎么用这份索引

- 找**功能**：先看下面的「症状 → 文件」，再看对应模块的 `@module` 注释。
- 找**符号**：看「符号索引」，一个导出对应一个文件。
- 找**调用方向**：看「依赖方向」，下层永不导入上层。

## 分层

| 层 | 目录 | 职责 | 允许依赖 |
| --- | --- | --- | --- |
| `core` | `lib/core/` | 错误码、配置默认值、缓存、变更流、元素注册表、动作日志、剪贴板、设备状态 | 无（最底层） |
| `hypr` | `lib/hypr/` | Hyprland 传输：S1 请求、S2 事件、实例发现、Lua 执行、状态读取、按键与文本注入、失败归类、运行时 ledger 与恢复 | core |
| `wayland` | `lib/wayland/` | virtual pointer 协议（指针注入） | core |
| `a11y` | `lib/a11y/` | AT-SPI 常驻 python 桥、应用会话、动作调用 | core, hypr |
| `browser` | `lib/browser/` | Firefox Remote Agent：BiDi 传输、页面会话、DOM 助手、sessionstore、启用与重启 | core |
| `safety` | `lib/safety/` | 危险动作与批量选择分类 | core |
| `desktop` | `lib/desktop/` | 领域能力：act / keys / shell / capture / look / overview / pixel | core, hypr, a11y, browser, safety |
| `tools` | `lib/tools/` | 38 个工具的 schema 与执行入口 | core, desktop, browser, safety |
| `root` | `lib/` | 插件入口与跨域读模型 | 本层之下全部 |

依赖方向单向：`core → hypr / wayland / a11y / browser / safety → desktop → tools → root`。
`lib/core/` 不导入任何上层模块；`lib/tools/` 只被 `lib/index.js` 引用。

## 症状 → 文件

| 我想找… | 看这里 |
| --- | --- |
| 某个配置项的默认值 | `lib/core/config.js` 的 `normalizeConfig` |
| 为什么某个动作被拒绝 | `lib/safety/risk.js` 的 `classify` / `guard` |
| 元素 id 从哪来、失效怎么判 | `lib/core/registry.js`、`lib/tools/browser.js` 的 `resolveElement` |
| 点击后怎么校验 | `lib/browser/session.js` 的 `click`、`lib/browser/dom.js` 的 `OBSERVER_SOURCE` |
| 中文怎么输入 | `lib/browser/dom.js` 的 `FILL_SOURCE`；AT-SPI 侧 `lib/a11y/actions.js` 的 `typeText` |
| 屏幕文字从哪读 | `lib/read.js` → `lib/browser/session.js` → `lib/a11y.js` 的 `text` |
| 表格怎么读 | `lib/browser/dom.js` 的 `DESCRIBE_SOURCE`；AT-SPI `lib/a11y/bridge.py` 的 `op_tables` |
| 拉起带调试端口的 Firefox | `lib/browser/activate.js` 的 `enable` |
| 重启后标签怎么恢复 | `lib/browser/sessionstore.js` 的 `readTabs` / `decodeMozLz4` |
| 为什么读状态不再调 hyprctl | `lib/core/state-cache.js` 的 `read` + `lib/hypr/events.js` 的 `recent` |
| 运行时改动怎么撤销/恢复 | `lib/hypr/ledger.js` 的 `record` / `recover` |
| 截图怎么映射到逻辑坐标 | `lib/desktop/look.js` 的 `mapPoint`、`lib/desktop/capture.js` 的 `capture` |
| 动作历史与撤销 | `lib/core/action-log.js` 的 `ActionLog` |
| 键盘组合键怎么编码 | `lib/hypr/encoder.js`、`lib/wayland/wire.js` |
| 事件流怎么订阅 | `lib/hypr/events.js` 的 `recent` / `waitFor` |

## 模块

### `core`

| 模块 | 导出 | 依赖 |
| --- | --- | --- |
| `lib/core/action-log.js` | `ActionLog` `snapshotPage` `snapshotContext` | — |
| `lib/core/app-stack.js` | `STACK` `CHANNEL` `stackOf` `channelReadsTree` `channelHint` | — |
| `lib/core/change-feed.js` | `ChangeFeed` | — |
| `lib/core/clipboard.js` | `MAX_IMAGE_BYTES` `clipboardTypes` `historyAvailable` `readClipboardHistory` `decodeClipboardEntry` `sniffImage` `plausibleSize` `clipboardHasImage` `readClipboardImage` `writeClipboardImage` `fileUri` `fileUriList` `hasUriList` `parseUriList` `writeClipboardFiles` `readClipboardFiles` `clipboardImageDir` `putCaptureOnClipboard` | `./dependency.js` `./errors.js` |
| `lib/core/config.js` | `DEFAULT_MAX_CAPTURE_BYTES` `normalizeConfig` `Config` `resolveRuntimeRoot` `cacheDir` `captureDir` | — |
| `lib/core/dependency.js` | `DEPENDENCIES` `dependencyMessage` `failMissing` `hasProgram` `missingDependencies` | `./errors.js` |
| `lib/core/device-note.js` | `noteDeviceState` `knownDeviceState` `knownDevices` | — |
| `lib/core/errors.js` | `Code` `HyprlandError` `fail` `formatError` | — |
| `lib/core/index.js` | 副作用注册 | `./errors.js` `./config.js` `./state-cache.js` `./change-feed.js` `./registry.js` `./action-log.js` `./clipboard.js` `./device-note.js` |
| `lib/core/open.js` | `ALLOWED_SCHEMES` `REFUSED_SCHEMES` `classifyTarget` `openTarget` | `../core/errors.js` `./dependency.js` |
| `lib/core/registry.js` | `ElementRegistry` | — |
| `lib/core/snapshot-store.js` | `isSnapshotId` `snapshotPath` `saveSnapshot` `listSnapshots` `loadSnapshot` `latestSnapshot` `removeSnapshot` `pruneSnapshots` `LIMITS` | `./errors.js` `../desktop/snapshot.js` |
| `lib/core/state-cache.js` | `StateCache` | — |

### `hypr`

| 模块 | 导出 | 依赖 |
| --- | --- | --- |
| `lib/hypr/client.js` | `HyprClient` `abortedError` | `../core/errors.js` |
| `lib/hypr/dispatch.js` | `dspCall` `dispatch` | `./lua.js` |
| `lib/hypr/encoder.js` | `ENCODER_LUA` | — |
| `lib/hypr/errors.js` | `actionFailureCode` `cleanActionError` | `../core/errors.js` |
| `lib/hypr/events.js` | `HyprEvents` | `../core/errors.js` |
| `lib/hypr/instance.js` | `listInstances` `discoverInstance` `resolveWaylandSocket` `socketExists` | `../core/config.js` `../core/errors.js` |
| `lib/hypr/ledger.js` | `record` `list` `restore` `forget` `pending` `recover` | — |
| `lib/hypr/lua.js` | `REPLY_MARKER` `luaQuote` `luaValue` `wrapCode` `wrapDispatch` `cleanLuaError` `parseReply` `runLua` `luaDispatch` | `../core/errors.js` `./encoder.js` |
| `lib/hypr/recover.js` | `recoverState` | `../core/device-note.js` |
| `lib/hypr/rules.js` | `writeWindowRule` `writeWorkspaceRule` `writeLayerRule` `writeMonitorRule` `writeBind` `removeBind` `configGet` `configSet` `configSetMany` | `../core/errors.js` `./lua.js` `./ledger.js` |
| `lib/hypr/state.js` | `isTransposed` `monitorLogicalBox` `layoutBox` `normalizeMonitor` `normalizeWorkspace` `normalizeWindow` `readVersion` `readMonitors` `readWorkspaces` `readWindows` `readActiveWindow` `readActiveWorkspace` `readLayers` `readDevices` `readBinds` `readSubmap` `readCursorPos` `readConfigErrors` `readPlugins` `readDescriptions` `readAnimations` `readWorkspaceRules` `readDecorations` `readGlobalShortcuts` `readStatus` `readOption` `filterWindows` | `../core/errors.js` |
| `lib/hypr/text.js` | `parseKeyCombo` `characterPayload` `encodeText` `pressKeys` `typeAscii` `waylandEnv` `readClipboard` `writeClipboard` `pasteClipboard` `isTerminalClass` `typeText` `clearDrag` | `./lua.js` `../core/errors.js` `../core/dependency.js` |

### `wayland`

| 模块 | 导出 | 依赖 |
| --- | --- | --- |
| `lib/wayland/virtual-pointer.js` | `BUTTONS` `AXIS` `AXIS_SOURCE` `resolveButton` `resolveAxis` `resolveAxisSource` `NOTCH` `VirtualPointer` | `../core/errors.js` `./wire.js` |
| `lib/wayland/wire.js` | `fixed` `wlString` `WaylandConnection` `readU32` `abortedError` | `../core/errors.js` |

### `a11y`

| 模块 | 导出 | 依赖 |
| --- | --- | --- |
| `lib/a11y/actions.js` | `choose` `locate` `activate` `setText` `typeText` `hover` `value` `select` `focus` `scrollTo` `links` `table` `document` `attributes` `inspect` `waitFor` `waitElement` | `./client.js` `./element-match.js` |
| `lib/a11y/client.js` | `A11yBridge` `bridgeFor` `closeBridges` | `../core/errors.js` |
| `lib/a11y/element-match.js` | `WHICH` `stateOf` `valueText` `stateSignature` `matchesWhich` `describeElement` | — |
| `lib/a11y/session.js` | `TOOLKIT_ENV` `toolkitKey` `busAddress` `isEnabled` `setEnabled` `applications` `needsFor` `findProcesses` `relaunch` | `../core/errors.js` `../hypr/ledger.js` `./client.js` |
| `lib/a11y/webview.js` | `probeInspector` | — |

### `browser`

| 模块 | 导出 | 依赖 |
| --- | --- | --- |
| `lib/browser/activate.js` | `status` `enable` | `../core/errors.js` `./sessionstore.js` `./transport.js` |
| `lib/browser/bookmarks.js` | `findProfiles` `queryDatabase` `copyProfile` `chooseProfile` `readBookmarks` | `../core/errors.js` `../core/dependency.js` `../desktop/act.js` |
| `lib/browser/brute.js` | `DEFAULT_CONCURRENCY` `DEFAULT_LIMIT` `DEFAULT_MAX_MISSES` `parseStatusMatcher` `statusMatches` `judgeResponse` `hasVerdict` `buildRules` `maskSecret` `runBrute` | `../core/errors.js` `./http.js` `./wordlist.js` |
| `lib/browser/dom.js` | `INTERACTIVE_ROLES` `DESCRIBE_SOURCE` `DESCRIBE_DECLARATION` `toElement` `matchesQuery` `pickElements` `chooseElement` `FILL_SOURCE` `READ_SOURCE` `SCROLL_INTO_VIEW_SOURCE` `OBSERVER_SOURCE` `MUTATIONS_SOURCE` | — |
| `lib/browser/firefox.js` | `decompressMozLz4` `microToIso` `clampLimit` `readProfile` `readSession` `readFormHistory` `readPrefs` `parsePreference` `readPermissions` `readCookies` `readExtensions` `readFavicons` `readZoom` `readCertificates` | `../core/errors.js` `../tools/helpers.js` `./bookmarks.js` |
| `lib/browser/history.js` | `readVisits` `readPages` | `../core/errors.js` `./bookmarks.js` |
| `lib/browser/http.js` | `DEFAULT_TIMEOUT_MS` `DEFAULT_MAX_BODY_BYTES` `REDIRECT_MODES` `CookieJar` `parseSetCookie` `defaultPath` `normalizeHeaders` `headerValue` `digestBody` `decodeText` `decodeContent` `sendRequest` `parseTarget` `describePage` | `../core/errors.js` |
| `lib/browser/rdp-a11y.js` | `DEFAULT_MAX_NODES` `DEFAULT_DEPTH` `AUDIT_CHECKS` `accessibleRow` `accessibleDetail` `auditRow` `relationRows` `A11yReader` `A11yPicker` `ConsoleListener` | `../core/errors.js` |
| `lib/browser/rdp-debugger.js` | `DEFAULT_FRAME_COUNT` `DEFAULT_SOURCE_COUNT` `DEFAULT_SOURCE_BYTES` `ATTACH_SETTLE_MS` `attachOptions` `sourceRow` `frameRow` `checkLocation` `DebuggerSession` | `../core/errors.js` |
| `lib/browser/rdp-dom.js` | `DEFAULT_MAX_NODES` `attributesToMap` `parseSelector` `matchesSelector` `computedValue` `DomReader` | `../core/errors.js` |
| `lib/browser/rdp-extra.js` | `SIMULATE_TYPES` `fontFaceRow` `simulateRow` `resolvedUrlRow` `compatibilityRow` `ExtraReader` | `../core/errors.js` |
| `lib/browser/rdp-network.js` | `DEFAULT_KEEP` `DEFAULT_INCLUDE` `RequestRecorder` `decodeBody` `matchesFilter` | `../core/errors.js` |
| `lib/browser/rdp-storage.js` | `RESULT_KEY` `asyncSource` `asyncPollSource` `DEFAULT_LIMIT` `MAX_VALUE_CHARS` `STORES` `readStorageSource` `writeStorageSource` `removeStorageSource` `clearStorageSource` `listDatabasesSource` `readIndexedDBSource` `listCachesSource` `readCacheSource` `StorageReader` | `../core/errors.js` |
| `lib/browser/rdp-system.js` | `DEFAULT_LIMIT` `DEFAULT_IMAGE_DIM` `memoryRow` `processRow` `workerRow` `addonRow` `registrationRow` `autocompleteRow` `imageRow` `SystemReader` | `../core/errors.js` |
| `lib/browser/rdp-target.js` | `DEFAULT_RESOURCES` `RdpTarget` `listTabs` `pickTarget` | `../core/errors.js` |
| `lib/browser/rdp-writer.js` | `MAX_HTML_BYTES` `MAX_NODES` `isDestructive` `requireConfirm` `checkHtml` `checkNodes` `DomWriter` | `../core/errors.js` |
| `lib/browser/rdp.js` | `DEFAULT_PORT` `DEFAULT_TIMEOUT_MS` `pack` `FrameDecoder` `RdpClient` `probeRdp` | `../core/errors.js` |
| `lib/browser/session.js` | `BrowserSession` | `../core/errors.js` `./dom.js` `./transport.js` |
| `lib/browser/sessionstore.js` | `decodeLz4Block` `decodeMozLz4` `sessionFiles` `readTabs` `profileTabs` `findProfile` | — |
| `lib/browser/transport.js` | `protocolError` `deserialize` `BidiTransport` `probe` | `../core/errors.js` |
| `lib/browser/wordlist.js` | `ENCODINGS` `MAX_ENTRIES` `expandBraces` `encodeValue` `expandTemplate` `pendingPlaceholders` `readWords` `coerceList` `expandList` `buildPairs` | `../core/errors.js` |

### `safety`

| 模块 | 导出 | 依赖 |
| --- | --- | --- |
| `lib/safety/risk.js` | `DESTRUCTIVE_PATTERNS` `CAUTION_PATTERNS` `BULK_PATTERNS` `matchesAny` `classify` `guard` | `../core/errors.js` |

### `desktop`

| 模块 | 导出 | 依赖 |
| --- | --- | --- |
| `lib/desktop/act.js` | `sleep` `run` `which` `number` `parseWpctlVolume` `parsePamixer` `parseBrightness` `parseRfkill` `parseAwww` `clampPercent` `ACTIONS` `capabilities` `volumeStatus` `changeVolume` `toggleMic` `mediaStatus` `media` `brightnessStatus` `changeBrightness` `radioStatus` `toggleAirplane` `touchpads` `touchpadStatus` `setTouchpad` `notify` `notificationStatus` `toggleNotificationPanel` `toggleDnd` `wallpaperStatus` `setWallpaper` `randomWallpaper` `colorPick` `screenshot` `LAUNCHER_NAMES` `findLauncher` `launcher` `zoomToggle` `power` `act` | `../core/errors.js` `../core/dependency.js` `../core/device-note.js` `../hypr/ledger.js` `../hypr/lua.js` `./audio.js` |
| `lib/desktop/audio.js` | `parseWpctlList` `parseWpctlInspect` `parseWpctlVolumeLine` `parsePactlShort` `parsePactlDetail` `audioBackend` `listAudioDevices` `resolveAudioDevice` `setDefaultAudioDevice` `audioStatus` `changeAudioVolume` | `../core/errors.js` `./act.js` |
| `lib/desktop/capture.js` | `imageSize` `captureEnv` `capture` `saveCapture` `pruneCaptures` | `../core/errors.js` `../core/dependency.js` |
| `lib/desktop/index.js` | 副作用注册 | `./act.js` `./keys.js` `./shell.js` `./capture.js` `./look.js` `./overview.js` `./pixel.js` |
| `lib/desktop/keys.js` | `splitArguments` `resolveValue` `expandExpression` `describe` `parseBinds` `readKeybinds` `comboKey` `isDestructiveScript` `isDestructive` `preamble` `runBind` `configCandidates` `discoverConfigs` `parseHyprlangBinds` `listScripts` `runScript` | `../core/errors.js` `../hypr/lua.js` |
| `lib/desktop/look.js` | `targetFrame` `inspectRegion` `gridSpacingFor` `gridLabels` `tileFrames` `mapPoint` | `../core/errors.js` `./capture.js` `../hypr/instance.js` |
| `lib/desktop/overview.js` | `overview` | `../core/errors.js` `./capture.js` `../hypr/instance.js` |
| `lib/desktop/pixel.js` | `parsePixel` `samplePixels` `sampleImage` `samplePixel` | `../core/errors.js` `./capture.js` `../hypr/instance.js` |
| `lib/desktop/record.js` | `defaultRecordingDir` `recordingPath` `recordingArgs` `startRecording` `stopRecording` `recordingStatus` `probeRecording` `fileSize` `closeRecording` `compositeSupport` `startComposite` | `../core/errors.js` `../tools/helpers.js` `../core/dependency.js` `./act.js` |
| `lib/desktop/send-files.js` | `isChatWindow` `findChatWindows` `readPasteVerdict` `isLockedLabels` `readOpenChat` `messageFieldPoint` `sendFiles` | `../core/errors.js` `../core/clipboard.js` `../hypr/text.js` |
| `lib/desktop/session-restore.js` | `parseCmdline` `shouldRelaunch` `captureApps` `isRunning` `restoreApps` `waitForWindows` `requireApps` | `../core/errors.js` |
| `lib/desktop/shell.js` | `BAR_SIGNAL_TOGGLE` `BAR_SIGNAL_RELOAD` `barLayers` `readBars` `signalBars` `barsVisible` `withBarsHidden` `BAR_TOGGLE_HINT` `lockStatus` `clearCrashedLock` `lockSession` | `../core/errors.js` `../a11y.js` |
| `lib/desktop/snapshot.js` | `SNAPSHOT_VERSION` `captureState` `matchWindow` `diff` `validateSnapshot` | — |
| `lib/desktop/tray.js` | `splitItem` `listTrayItems` `unwrapVariant` `flattenMenu` `readTrayMenu` `clickTrayMenu` `readAllTrayMenus` | `./act.js` `../core/errors.js` |

### `tools`

| 模块 | 导出 | 依赖 |
| --- | --- | --- |
| `lib/tools/a11y.js` | `createA11yTool` | `../a11y.js` `../a11y/actions.js` `../a11y/session.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/act.js` | `createActTool` | `../desktop/act.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/app.js` | `createAppTool` | `../a11y/session.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/audio.js` | `ACTIONS` `createAudioTool` | `../core/errors.js` `../core/dependency.js` `../media/audio.js` `./helpers.js` |
| `lib/tools/bar.js` | `createBarTool` | `../desktop/shell.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/bookmarks.js` | `createBookmarksTool` | `../core/errors.js` `./helpers.js` `../browser/bookmarks.js` |
| `lib/tools/browser.js` | `createBrowserTool` | `../browser/activate.js` `../core/action-log.js` `../browser/dom.js` `../browser/session.js` `../core/errors.js` `../safety/risk.js` `./helpers.js` |
| `lib/tools/camera.js` | `ACTIONS` `createCameraTool` | `../core/errors.js` `../core/dependency.js` `../media/camera.js` `../core/clipboard.js` `./helpers.js` |
| `lib/tools/capture.js` | `createCaptureTool` | `../core/errors.js` `../core/dependency.js` `./helpers.js` |
| `lib/tools/clipboard.js` | `createClipboardTool` | `../hypr/text.js` `../core/clipboard.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/config.js` | `createConfigTool` | `../hypr/dispatch.js` `../hypr/ledger.js` `../hypr/rules.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/devtools.js` | `ACTIONS` `DESCRIPTION` `INCLUDE` `createDevtoolsTool` `parseInclude` `evaluateInPage` `summarizeResult` `runDebugStep` `runSysStep` `runStorageStep` | `../core/errors.js` `./helpers.js` `../browser/rdp.js` `../browser/http.js` `../devtools/launch.js` |
| `lib/tools/dom.js` | `ACTIONS` `DESCRIPTION` `createDomTool` | `../core/errors.js` `./helpers.js` |
| `lib/tools/events.js` | `createEventsTool` | `../core/errors.js` `./helpers.js` |
| `lib/tools/exec.js` | `createExecTool` | `../hypr/lua.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/firefox.js` | `createFirefoxTool` | `../core/errors.js` `./helpers.js` `../browser/bookmarks.js` `../browser/firefox.js` |
| `lib/tools/help.js` | `createHelpTool` | `./helpers.js` `../help.js` |
| `lib/tools/helpers.js` | `WINDOW_SELECTOR` `SCREENSHOT_FLAG` `RECT` `toolParameters` `OUTPUT_SCHEMA` `renderValue` `toLossless` `guard` `requireString` `optionalBoolean` `optionalInteger` `integerInRange` `clamp` `rectangle` `captureAndAttach` `imageInputActive` `shouldAttach` `lockedWarning` `windowFilter` `regionImpliesTarget` | `../core/errors.js` |
| `lib/tools/history.js` | `createHistoryTool` | `../core/errors.js` `./helpers.js` `../browser/bookmarks.js` `../browser/history.js` |
| `lib/tools/http.js` | `ACTIONS` `DESCRIPTION` `createHttpTool` | `../core/errors.js` `../browser/http.js` `../browser/brute.js` `../browser/wordlist.js` `./helpers.js` |
| `lib/tools/input.js` | `createInputTool` `actOnElement` `waitForText` | `../core/errors.js` `../input/evdev.js` `../input/keymap.js` `../hypr/text.js` `../a11y/actions.js` `../safety/risk.js` `./helpers.js` |
| `lib/tools/keys.js` | `isDestructive` `createKeysTool` `mapHyprlang` | `../desktop/keys.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/layout.js` | `createLayoutTool` | `../hypr/lua.js` `../hypr/ledger.js` `../core/errors.js` `./helpers.js` `../help.js` |
| `lib/tools/lock.js` | `createLockTool` | `../desktop/shell.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/look.js` | `createLookTool` | `../desktop/look.js` `../desktop/shell.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/lua.js` | `createLuaTool` | `../core/errors.js` `./helpers.js` |
| `lib/tools/monitor.js` | `createMonitorTool` | `../hypr/lua.js` `../core/errors.js` `./helpers.js` `../hypr/rules.js` |
| `lib/tools/overview.js` | `createOverviewTool` | `../desktop/overview.js` `./helpers.js` |
| `lib/tools/pixel.js` | `createPixelTool` | `../desktop/pixel.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/read.js` | `createReadTool` | `../read.js` `./helpers.js` |
| `lib/tools/record.js` | `createRecordTool` | `../core/errors.js` `./helpers.js` `../desktop/record.js` |
| `lib/tools/registry.js` | `TOOL_FACTORIES` `createTools` | `./a11y.js` `./act.js` `./app.js` `./bar.js` `./bookmarks.js` `./browser.js` `./audio.js` `./camera.js` `./capture.js` `./devtools.js` `./dom.js` `./clipboard.js` `./config.js` `./events.js` `./exec.js` `./firefox.js` `./help.js` `./history.js` `./http.js` `./input.js` `./keys.js` `./layout.js` `./lock.js` `./look.js` `./lua.js` `./monitor.js` `./overview.js` `./pixel.js` `./read.js` `./record.js` `./send.js` `./snapshot.js` `./state.js` `./system.js` `./tray.js` `./wait.js` `./window.js` `./workspace.js` |
| `lib/tools/send.js` | `createSendTool` | `../core/errors.js` `./helpers.js` `../desktop/send-files.js` |
| `lib/tools/snapshot.js` | `ACTIONS` `DESCRIPTION` `snapshotDirectory` `createSnapshotTool` | `../core/config.js` `../core/errors.js` `../core/snapshot-store.js` `../desktop/snapshot.js` `../desktop/session-restore.js` `../hypr/lua.js` `./helpers.js` |
| `lib/tools/state.js` | `createStateTool` | `../core/errors.js` `./helpers.js` |
| `lib/tools/system.js` | `ACTIONS` `DESCRIPTION` `createSystemTool` | `../core/errors.js` `../system/upower.js` `./helpers.js` `../system/procfs.js` |
| `lib/tools/tray.js` | `createTrayTool` | `../desktop/tray.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/wait.js` | `createWaitTool` | `../a11y/actions.js` `../a11y/element-match.js` `../desktop/capture.js` `../hypr/instance.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/window.js` | `createWindowTool` | `../hypr/lua.js` `../hypr/errors.js` `../core/errors.js` `./helpers.js` |
| `lib/tools/workspace.js` | `createWorkspaceTool` | `../hypr/lua.js` `../core/errors.js` `../hypr/errors.js` `./helpers.js` |

### `root`

| 模块 | 导出 | 依赖 |
| --- | --- | --- |
| `lib/a11y.js` | `matchLayer` `isOnScreen` `matchWindow` `absolutize` `linkTargets` `text` `tables` `ensure` `a11y` `clearTreeCache` `onlyActive` | `./core/errors.js` `./a11y/client.js` `./a11y/session.js` |
| `lib/devtools/launch.js` | `PREFS` `defaultProfileDir` `writePrefs` `launchDevtools` `stopDevtools` `removeProfile` | `../core/errors.js` |
| `lib/help.js` | `LAYOUTS` `COORDINATE_HELP` `DISPATCHER_HELP` `RULES_HELP` `EVENT_HELP` `SELECTOR_HELP` `LAYOUT_HELP` `COMPUTER_HELP` `POINTER_HELP` `HELP` | — |
| `lib/index.js` | `name` `inject` `hasHyprland` `apply` | `./core/config.js` `./service.js` `./skill.js` `./viewer.js` `./tools/registry.js` |
| `lib/input/evdev.js` | `EV_SYN` `EV_KEY` `EV_REL` `EV_ABS` `EV_MSC` `EV_SW` `EV_LED` `EV_SND` `EV_REP` `EVENT_SIZE` `MAX_DURATION_MS` `MAX_EVENTS` `KINDS` `parseEvents` `typeName` `describeEvent` `parseBitmap` `readDeviceCaps` `listInputDevices` `classify` `deviceNode` `deviceDir` `filterEvents` `matchKeys` `captureEvents` | `../core/errors.js` `./keymap.js` |
| `lib/input/keymap.js` | `keyName` `keyCode` `keyNames` `KEY_NAMES` | — |
| `lib/mcp/server.js` | `SUPPORTED_VERSIONS` `PROTOCOL_VERSION` `METHODS` `LEGACY_METHODS` `NOTIFICATIONS` `UNSUPPORTED_PROTOCOL_VERSION` `MISSING_REQUIRED_CLIENT_CAPABILITY` `VERSION_KEY` `CAPABILITIES_KEY` `CLIENT_INFO_KEY` `SERVER_INFO_KEY` `serverVersion` `structuredContentFor` `requestVersion` `createMcpServer` `serveStdio` | `../core/config.js` `../core/errors.js` `../service.js` `../tools/registry.js` |
| `lib/media/audio.js` | `AUDIO_DIR` `MAX_DURATION_MS` `MIN_DURATION_MS` `MIN_SAMPLE_RATE` `MAX_SAMPLE_RATE` `parseWpctlSources` `pickAudioFormat` `audioArgs` `audioDir` `audioPath` `listAudioSources` `recordAudio` `mimeFor` `fileSize` | `../core/errors.js` `../core/dependency.js` |
| `lib/media/camera.js` | `CAMERA_DIR` `DEFAULT_SIZES` `MAX_DURATION_MS` `MAX_FRAMES` `MIN_INTERVAL_MS` `MAX_IMAGE_BYTES` `parseV4L2Controls` `parseV4L2Formats` `clampDimension` `filterFilter` `describeValue` `pickControlOverrides` `cameraArgs` `recordArgs` `burstArgs` `devicePath` `listCameras` `failAborted` `captureDir` `capturePath` `burstPattern` `cameraInfo` `applyControls` `capturePhoto` `recordVideo` `burstPhotos` `firstCameraNode` `explainCameraFailure` `fileSize` | `../core/errors.js` `../core/dependency.js` `../desktop/act.js` |
| `lib/read.js` | `readWindow` | `./a11y.js` `./core/errors.js` `./browser/dom.js` `./safety/risk.js` |
| `lib/service.js` | `HyprlandService` | `./desktop/capture.js` `./desktop/record.js` `./core/config.js` `./core/errors.js` `./hypr/client.js` `./hypr/events.js` `./hypr/instance.js` `./hypr/lua.js` `./hypr/state.js` `./core/action-log.js` `./browser/session.js` `./browser/rdp.js` `./browser/rdp-target.js` `./browser/rdp-dom.js` `./browser/rdp-network.js` `./browser/http.js` `./browser/rdp-debugger.js` `./browser/rdp-writer.js` `./browser/rdp-system.js` `./browser/rdp-storage.js` `./browser/rdp-a11y.js` `./browser/rdp-extra.js` `./tools/devtools.js` `./core/registry.js` `./core/state-cache.js` `./wayland/virtual-pointer.js` |
| `lib/skill.js` | `SKILL_NAME` `SKILL_DESCRIPTION` `SKILL_WHEN_TO_USE` `SKILL_CONTENT` `registerSkill` | — |
| `lib/system/procfs.js` | `nodeIo` `readBattery` `readLoad` `readMemory` `readThermal` `readDisk` `readUptime` `parseStat` `readProcesses` `probe` | — |
| `lib/system/upower.js` | `UPOwer_TIMEOUT_MS` `parseUpowerInfo` `listPowerDevices` `readBatteryHealth` `readThermalZones` `hottestZone` `upowerUnavailable` | `../core/errors.js` `../core/dependency.js` |
| `lib/viewer.js` | `installViewer` | — |
