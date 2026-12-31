# 开发、安全与发布

开发约定以根目录 [AWEI-WORK.md](../AWEI-WORK.md) 为准，贡献流程见 [CONTRIBUTING.md](../CONTRIBUTING.md)。仅构建 Windows，本机工作区与 SSH 连接独立管理。

## 运行与检查

准备 Node.js 22+、pnpm、Rust stable 和 Windows Tauri 构建依赖。

~~~powershell
pnpm install --frozen-lockfile
pnpm tauri dev

pnpm lint
pnpm check-types
pnpm build:web
pnpm build
pnpm size
cd src-tauri
cargo fmt --all -- --check
cargo clippy --all-targets --locked -- -D warnings
~~~

依赖/模块入口变更额外检查 `pnpm knip --include 'files,dependencies,unlisted,unresolved'` 与生产依赖审计，不机械删除内部仍调用的 exports。默认仓库不保存测试及测试依赖；必要临时验证在仓库外进行，并明确模拟与真实设备边界。

开发与正式构建使用主程序及手机内嵌页，不再构建或分发辅助 CLI。主二进制 dev/release 都叫 `awei-work`；Windows 运行中的实例会锁 exe。不要为释放构建锁无差别结束用户进程。编译缓存 `target/` 与安装包不是同一物，清理会增加下次构建时间。

内置 Java 服务仍需安装 JDTLS 和其支持的 JDK。首次启用时从 Maven Central 下载固定版本 Lombok 1.18.48，并验证内置 SHA256 后原子缓存，限时 30 秒、最多 10 MiB；后续只校验本机缓存，损坏时重新下载。未访问网络成功时普通 Java 功能仍可启动，恢复网络后可点击当前 Java 文件状态栏的语言服务入口重启。缓存位于应用 cache 目录的 `lsp/lombok/`，项目索引在 `lsp/jdtls/`；不修改项目 POM/Gradle、原 JDTLS 安装或其他编辑器配置。接入依据见 [Lombok 执行路径](https://projectlombok.org/contributing/lombok-execution-path) 与 [JDTLS 启动参数](https://github.com/eclipse-jdtls/eclipse.jdt.ls/blob/main/org.eclipse.jdt.ls.product/scripts/jdtls.py)。

## 安全边界

PTY/Git/LSP 复用工作区授权；插件权限核对 `src-tauri/capabilities/`，应用命令仍自行校验输入。文件/网络/进程操作有大小、时间和并发上限，阻塞操作不占用界面线程。

Web 手机桥接是远程 shell，必须设置个人密码，并放在可信网络/VPN 后；Claude 网关只监听回环并校验令牌。凭据、正文和输入不写诊断。设置中的供应商信息及定时消息可能含本机明文数据，备份或共享前检查；密码哈希与消息明文不能混为同一保护方式。

当前 asset scope 为 `**`，允许加载应用可访问的本地媒体，不是只读项目文件沙箱。CSP 的 img/media 只允许准确的本机 asset origin 及既有来源；不能为修预览放开任意 HTTP 图片/媒体。网页开发预览有脚本/存储权限，不应当作完整隔离不可信网站的沙箱。

不把 OSC 或文件内容当命令执行；Markdown 过滤 HTML/危险协议，链接经业务校验。公开 HTTP、跨窗口读改写、外部文件/Git 并发等已知边界见 [限制](issues.md)。

## 构建与版本

统一用仓库包装器 `pnpm tauri build`，不绕过 `scripts/tauri.mjs`。默认只生成 Windows x64 NSIS 安装包，不生成 MSI。

本机打包时，包装器对源码、配置及二进制资源生成指纹。相对上一次成功打包发生变化时自动递增 patch，同步 package.json、Cargo.toml、Cargo.lock 和 tauri.conf.json，失败时回滚清单。`.terax-package-state.json` 为忽略的本机状态。Actions 使用提交中的版本，版本标签须与四份清单一致。

安装包位于 `src-tauri/target/release/bundle/nsis/`。NSIS 为 currentUser，默认装到 `%LOCALAPPDATA%\awei-work`，不需要管理员权限，更新时不弹提权。1.4.2 及更早为 perMachine；`installer-hooks.nsh` 在首次安装时调用旧卸载程序移除旧版（只弹一次提权，不清理用户数据），并把开机启动指向新位置。

安装器直接覆盖更新，不再询问是否卸载旧版；同版本重装也直接覆盖，除上述一次迁移外，更新不调用旧卸载程序，也不清理用户数据。升级前保存文件并退出旧版本，运行检测仍会提示关闭程序。系统中的正常卸载入口保留。自定义 `src-tauri/installer.nsi` 基于 Tauri CLI 2.11.4 官方模板，移除维护选择页及旧版卸载分支；升级 Tauri CLI 时需对照该版本模板同步运行检测、WebView2、快捷方式和卸载行为。

安装包不登记任何文件关联，只保留文件夹右键菜单。`installer-hooks.nsh` 的 `RELEASE_FILE_TYPES` 在每次安装时清除 1.4.7 及更早版本写入的关联，并按备份值还原。

正式构建只允许一个实例：再次启动时激活已有主窗口，命令行带的文件、文件夹和 `--run` 命令通过事件转交给它。开发构建不受限制，可以和已安装的软件同时运行。

## 正式发布

1. 确认范围和验收，更新 [issues](issues.md)。需要增加版本时运行 `pnpm release:prepare`，一次同步四份版本清单。
2. 提交最终源码及版本，创建同版本的 `v<version>` 标签并推送。Release 工作流在 `windows-latest` 上检查、构建和上传 Windows x64 NSIS 安装包。
3. 工作流先上传 Release 草稿，核对主程序版本、附件大小和 SHA256，通过后将草稿发布为正式版。在该次 Actions 的 Summary 查阅安装包校验值，在 GitHub Releases 下载。
4. 需要先验证云端打包时，到 Release 工作流手动运行 `main` 或开发分支。预览安装包在该次运行的 Artifacts 保留 3 天。分支试跑不会创建标签或 Release。

正式发布以版本标签为准。若构建或上传失败，可重跑对应的 Actions。已公开发布的版本使用新版本号更新，原标签和附件保留。可继续使用本机打包生成供本机安装的包。

每次启动检查本仓库 `zhiweiiii/awei-work` 的正式 Release。点「立即更新」后由 `src-tauri/src/modules/updater.rs` 下载 NSIS 安装包，核对 GitHub 公布的 SHA256，再以 `/P /R /UPDATE` 运行安装程序并重新打开。有未保存文件或终端任务时先说明影响，再确认一次。下载跟随 Windows 系统代理；失败时显示原因并提供下载页面。

项目品牌统一为 awei-work，安装包、辅助命令和源码包名同步更名。应用 bundle id、旧配置键/目录、IPC、shell 环境标识及 Explorer 注册表键保留兼容；否则已有项目、主题、定时任务和窗口记录可能无法读取。旧 `.terax-theme` 文件仍可导入，新文件使用 `.awei-work-theme`；更新检查兼容旧安装包名，不重命名已发布的历史附件。

更新不使用签名密钥，信任来自 HTTPS、固定的仓库地址和 GitHub 公布的摘要；仓库账号须开启两步验证。更新依赖安装包名 `awei-work_<version>_x64-setup.exe` 和 Release 附件摘要，发布流程不能改名。

## 文档维护

文档只写当前有效行为、关键原因、限制和必要维护步骤。新增功能更新对应主题；修复在 issues 简记结果与验证范围。重复说明不在多篇复制，废弃过程日志和文件清单留给 Git 历史。不要把静态/模拟验证写成真机验收，也不作无缺陷承诺。
