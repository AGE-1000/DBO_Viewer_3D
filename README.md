# DBO Viewer 3D V0.34 源码

> 以下介绍与截图来自 RaGEZONE 论坛发布帖：[DBO Viewer 3D](https://forum.ragezone.com/threads/dbo-viewer-3d.1280694/)。

I’d like to share my program with you all.

**DBO Viewer 3D** is a tool for exploring Dragon Ball Online assets. Select your game client folder, and the program finds models, maps, animations, and effects.

- **3D model viewer** – Browse characters, NPCs, mobs, vehicles, buildings, weapons, and quest items. Search by name, rotate models, and zoom in for a closer look.
- **Maps and exploration** – View an entire world or a selected area, move the camera freely, or walk and fly using a model of your choice. You can also pick a random model from selected categories. If the client includes compatible spawn tables, the viewer shows where NPCs and mobs appear.
- **Animations and effects** – Play, pause, adjust playback speed, and scrub through animation clips. Preview supported EFF effects, including the flying dragons from Budokai auras.
- **Character customization** – Choose clothing, boots, gloves, weapons, back accessories, auras, and vehicles separately. Scroll over a dropdown to switch items. Save your outfit and use it while exploring maps.
- **Import and export** – Import 3D models or export them as GLB with textures and compatible animations, or as OBJ with materials and textures. You can also export a ZIP containing the model and separate texture files.
- **3D testing and settings** – Scan assets in bulk and generate a report on errors and missing resources. The program remembers the last game client folder and supports both Polish and English.

If you spot anything that could be improved, please let me know. If possible, include a screenshot and a log file.

## Screenshots

| [![DBO Viewer 3D – 3D model viewer](docs/screenshots/01.png)](docs/screenshots/01.png)<br>**3D model viewer** | [![DBO Viewer 3D – mob model](docs/screenshots/02.png)](docs/screenshots/02.png)<br>**Mob models** |
| :---: | :---: |
| [![DBO Viewer 3D – world map overview](docs/screenshots/03.png)](docs/screenshots/03.png)<br>**World map overview** | [![DBO Viewer 3D – map exploration](docs/screenshots/04.png)](docs/screenshots/04.png)<br>**Map exploration** |
| [![DBO Viewer 3D – dungeon map overview](docs/screenshots/05.png)](docs/screenshots/05.png)<br>**Dungeon map overview** | [![DBO Viewer 3D – town map walk mode](docs/screenshots/06.png)](docs/screenshots/06.png)<br>**Town map / walk mode** |

本仓库是 **DBO Viewer 3D V0.34** 的 Go 源码工程，采用本地 WebView2 桌面窗口与本机 HTTP API。

- 版本：`0.34`
- 语言：Go（`go.mod` 要求 1.24+）
- 桌面宿主：`github.com/jchv/go-webview2` + Microsoft Edge WebView2 Runtime
- 前端：原生 ES modules + three.js（位于 `src/web/`）
- 构建：CMake（统一构建、CTest、安装入口）或直接使用 Go 工具链

## 目录

| 路径 | 说明 |
| --- | --- |
| `src/` | Go 源码（`package main`） |
| `src/web/` | 内嵌的 HTML/CSS/JS 前端与第三方资源 |
| `src/vendor/` | 锁定的 Go 依赖，可离线构建 |
| `src/*_test.go` | 19 个单元/集成测试（PAK、EFF、GWP、DDS、贴图选择、HTTP 总览流） |
| `docs/screenshots/` | 项目截图 |
| `types.h` | C11/C++ 可包含的结构体布局与常量定义，带静态断言 |
| `CMakeLists.txt` | CMake 构建、CTest 与安装脚本 |
| `README.md` | 项目说明 |

仓库仅包含源码、测试、构建脚本与文档；构建产物、本地工具链、临时文件与生成的可执行文件不纳入版本库。

## 构建

要求 Go 1.24 或更新版本（已在 Go 1.27.5 上验证）。依赖已放在 `src/vendor/`，构建和测试不需要联网。

### CMake（推荐）

```powershell
# 如果 go 不在 PATH，可指定 DBO_GO_EXECUTABLE
cmake -S . -B build_cmake -G "MinGW Makefiles" `
      -DDBO_GO_EXECUTABLE=C:/path/to/go.exe
cmake --build build_cmake
ctest --test-dir build_cmake --output-on-failure
```

产物：`build_cmake/DBO_Viewer_3D.exe`。

安装目标会安装可执行文件和文档：

```powershell
cmake --install build_cmake --prefix dist
```

> 使用 MinGW Makefiles 生成器时需保证 `mingw32-make` 在 PATH 中；也可以使用 Ninja 或其他已安装的生成器。

### 直接 Go 构建

```powershell
cd src
go test -count=1 ./...
go build -trimpath -o ../build/DBO_Viewer_3D.exe .
```

## 运行

- 直接运行会启动本地 WebView2 桌面窗口，需要系统安装 Microsoft Edge WebView2 Runtime。
- 无浏览器/服务模式适用于自动化和排障：

```powershell
build\DBO_Viewer_3D.exe --no-browser
```

程序向 stderr 打印带随机 36 位十六进制访问令牌的 URL，例如：

```
http://127.0.0.1:64531/4a70f90ca1c9c113ab3c67076e9a22c316b0
```

所有 API 与静态资源都位于该令牌路径下；不带令牌访问 `/` 或 `/api/*` 会返回 404。调用 `POST <URL>/api/exit` 可结束服务。

## 测试与检查

```powershell
cd src
go test -count=1 ./...
go vet ./...
```

CMake 流程中可运行：

```powershell
ctest --test-dir build_cmake --output-on-failure
```

测试覆盖 PAK 明文/Crisis/DES 解密与布局解析、EFF 效果库读取、GWP 尺寸/扇区/总览流、DDS（DXT1/RGB）解码与 mip 生成、蒙版混合与烘焙、贴图/光照图选择、HTTP 令牌校验、偏好、诊断与退出接口。

## 说明

- 源码采用 Go，与 `go-webview2` 桌面宿主和 WebView2 前端保持一致。
- `types.h` 供 C/C++ 侧检查 API JSON/文件记录的结构体、字段偏移与常量；已使用 GCC C11 和 G++ C++17 编译验证。
- `src/web/` 为项目内嵌前端及第三方资源，相关许可证保留于 `src/web/desktop-licenses.txt` 与 `src/vendor/`。
- `src/vendor/` 中的 WebView2Loader DLL 属于 `go-webview2` 的构建依赖，随 vendor 一起保留。
