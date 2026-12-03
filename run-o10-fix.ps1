# MlioNix 同步器粘贴+回车修复：一键编译 + O10 测试 + 打包
# 用法：在 Win11 主机上双击同目录的 run-o10-fix.bat 即可，全程不用手动敲命令。
# 流程：检查分支 -> dotnet publish 同步引擎 -> 同步到 src-tauri -> 跑 --audit o10check
#       -> 只有测试通过才 bunx tauri build 打 NSIS 包并拷到桌面。
# 不会做的事：不 git push、不跑 bun run desktop:prepare、不杀 aliasmode.exe / sidecar 进程。
$ErrorActionPreference = 'Stop'
$RepoRoot = $PSScriptRoot
Set-Location $RepoRoot
$LogFile = Join-Path $RepoRoot 'run-o10-fix.log'
Start-Transcript -Path $LogFile -Append | Out-Null

try {
    Write-Host "== 1/5 仓库检查 ==" -ForegroundColor Cyan
    Write-Host "目录：$RepoRoot"
    git branch --show-current
    git log --oneline -1
    git status --porcelain

    # 主机侧内容核对（git status 在日志里有时显示不全，以文件内容为准）。
    if (-not (Select-String -Path web\app.tsx -Pattern 'linear-dark' -Quiet)) { throw 'web\app.tsx 里没找到 linear-dark，主题代码不在当前目录上，先别打包。' }
    if (-not (Select-String -Path sync-engine\Services\GlobalInputSyncService.cs -Pattern 'master-dispatch' -Quiet)) { throw 'GlobalInputSyncService.cs 里没找到 master-dispatch，Gemini 的同步器修复不在当前目录上，先别打包。' }
    if (-not (Select-String -Path web\batch-edit-modals.tsx -Pattern 'window_appearance' -Quiet)) { throw 'web\batch-edit-modals.tsx 里没找到 window_appearance，窗口外观功能不在当前目录上，先别打包。' }
    Write-Host '内容核对通过：主题（linear-dark）、同步器修复（master-dispatch）与窗口外观（window_appearance）都在树上。'

    # 打包前先确认运行时资源在位：缺了它们 tauri build 会失败。之前两次失败都是这个原因
    #（desktop:prepare 会先删 firefox/playwright 再因缺环境变量退出；不要再跑它）。
    if (-not (Test-Path src-tauri\resources\firefox\aliasmode.exe)) { throw 'src-tauri\resources\firefox\aliasmode.exe 不存在，Firefox 运行时资源丢了，先从已安装的 E:\MlioNix\firefox 拷回来再打包。' }
    if (-not (Test-Path src-tauri\resources\playwright\node\node.exe)) { throw 'src-tauri\resources\playwright\node\node.exe 不存在，Playwright 运行时资源丢了，先从已安装的 E:\MlioNix\playwright 拷回来再打包。' }
    Write-Host '运行时资源已确认在位（firefox / playwright）。'

    Write-Host "`n== 2/5 工具链 ==" -ForegroundColor Cyan
    # Home 目录按交接文档推导：源码在 <Home>\.gemini\antigravity\scratch\aliasmode
    $homeBase = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot '..\..\..\..\Home'))
    if (-not (Test-Path $homeBase)) { $homeBase = 'E:\Antigravity_Acc2\Home' }
    Write-Host "Home：$homeBase"
    $msvcBase = Join-Path $homeBase '.msvc\VC\Tools\MSVC\14.44.35207'
    $xwin = Join-Path $homeBase '.xwin'
    if (Test-Path $msvcBase) {
        $env:PATH = "$(Join-Path $homeBase '.bun\bin');$(Join-Path $homeBase '.cargo\bin');$msvcBase\bin\Hostx64\x64;$(Join-Path $xwin 'sdk\bin\x64');$env:PATH"
        $env:CARGO_HOME = Join-Path $homeBase '.cargo'
        $env:RUSTUP_HOME = Join-Path $homeBase '.rustup'
        $env:LOCALAPPDATA = Join-Path $homeBase 'AppData\Local'
        $env:LIB = "$msvcBase\lib\x64;$(Join-Path $xwin 'crt\lib\x64');$(Join-Path $xwin 'sdk\lib\ucrt\x64');$(Join-Path $xwin 'sdk\lib\um\x64')"
        $env:INCLUDE = "$msvcBase\include;$(Join-Path $xwin 'crt\include');$(Join-Path $xwin 'sdk\include\ucrt');$(Join-Path $xwin 'sdk\include\um');$(Join-Path $xwin 'sdk\include\shared')"
        Write-Host '已按交接文档设置 MSVC / xwin 环境变量'
    } else {
        Write-Host "没找到 $msvcBase，跳过 MSVC 环境变量设置（只编 C# 同步引擎不需要它，打 NSIS 时才需要）" -ForegroundColor Yellow
    }
    $dotnet = Get-Command dotnet -ErrorAction SilentlyContinue
    if (-not $dotnet) { throw '找不到 dotnet。请先在主机上装 .NET 10 SDK，再重新双击运行。' }
    Write-Host "dotnet：$(dotnet --version)"

    Write-Host "`n== 3/5 编译同步引擎 ==" -ForegroundColor Cyan
    dotnet publish sync-engine\AliasModeSync.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o resources\sync
    if ($LASTEXITCODE -ne 0) { throw "dotnet publish 失败，退出码 $LASTEXITCODE" }
    Copy-Item -Force resources\sync\mlio-sync-engine.exe src-tauri\resources\sync\mlio-sync-engine.exe
    $exe = Get-Item resources\sync\mlio-sync-engine.exe
    Write-Host "已生成：$($exe.FullName)，$([math]::Round($exe.Length / 1MB, 2)) MB，$($exe.LastWriteTime)"

    Write-Host "`n== 4/5 跑 O10 回归测试（完整 --audit，会拉起真实 Chromium 窗口，耗时较长） ==" -ForegroundColor Cyan
    Write-Host '注意：测试期间请保持登录桌面、不要锁屏，窗口会自己开合。'
    & "$RepoRoot\resources\sync\mlio-sync-engine.exe" --audit o10check
    $auditExit = $LASTEXITCODE
    Write-Host "审计退出码：$auditExit"
    if ($auditExit -ne 0) { throw "O10 / --audit 没通过（退出码 $auditExit），先看上面日志里的 O10a/O10b 行，再修，不继续打包。" }

    Write-Host "`n== 5/5 打 NSIS 安装包 ==" -ForegroundColor Cyan
    # 前端改了就要先重编 sidecar，否则打出来的包还是旧界面（交接文档第四节第 4 条）。
    # 只做 prepare 里的编译 sidecar 这一步：同样的 bun 命令、同样的入口和参数，不碰
    # firefox/playwright 资源，也不跑 desktop:prepare。
    Write-Host '重编 sidecar（把新前端打进去）…' -ForegroundColor Cyan
    $prevEAP2 = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    bun build --compile --target=bun-windows-x64-baseline --define=ALIASMODE_COMPILED=true --external=playwright-core --external=chromium-bidi --external=electron sidecar-entry.ts --outfile src-tauri\binaries\aliasmode-sidecar-x86_64-pc-windows-msvc.exe > run-o10-sidecar-build-out.log 2> run-o10-sidecar-build-err.log
    $sidecarExit = $LASTEXITCODE
    $ErrorActionPreference = $prevEAP2
    if ($sidecarExit -ne 0) {
        Write-Host '--- sidecar build stdout（最后 20 行）---' -ForegroundColor Yellow
        Get-Content run-o10-sidecar-build-out.log -Tail 20 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host $_ }
        Write-Host '--- sidecar build stderr（最后 20 行）---' -ForegroundColor Yellow
        Get-Content run-o10-sidecar-build-err.log -Tail 20 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host $_ }
        throw "sidecar 编译失败，退出码 $sidecarExit，完整输出在 run-o10-sidecar-build-out.log / run-o10-sidecar-build-err.log"
    }
    $sidecar = Get-Item src-tauri\binaries\aliasmode-sidecar-x86_64-pc-windows-msvc.exe
    Write-Host "sidecar 已重编：$([math]::Round($sidecar.Length / 1MB, 2)) MB，$($sidecar.LastWriteTime)"
    # 注意：不能用 2>&1 接输出——PS 5.1 里 stderr 合进成功流会变成终止错误，
    # tauri 的 --no-sign 警告一出现就直接杀掉整个命令（18:34 就是这么失败的）。
    # 改成 stdout/stderr 各写一个文件，期间把 ErrorActionPreference 降为 Continue。
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    bunx tauri build --bundles nsis --no-sign > run-o10-tauri-build-out.log 2> run-o10-tauri-build-err.log
    $tauriExit = $LASTEXITCODE
    $ErrorActionPreference = $prevEAP
    if ($tauriExit -ne 0) {
        Write-Host '--- tauri build stdout（最后 20 行）---' -ForegroundColor Yellow
        Get-Content run-o10-tauri-build-out.log -Tail 20 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host $_ }
        Write-Host '--- tauri build stderr（最后 20 行）---' -ForegroundColor Yellow
        Get-Content run-o10-tauri-build-err.log -Tail 20 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host $_ }
        throw "tauri build 失败，退出码 $tauriExit，完整输出在 run-o10-tauri-build-out.log / run-o10-tauri-build-err.log"
    }
    $src = Get-ChildItem 'src-tauri\target\release\bundle\nsis\*.exe' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $src) { throw '没找到 NSIS 安装包。' }
    $dest = Join-Path ([Environment]::GetFolderPath('Desktop')) 'MlioNix_0.1.0-beta.75_x64-setup.exe'
    Copy-Item -Force $src.FullName $dest
    # 2026-12-03 用户要求：以后每次打包完，自动再往 ZhiHao 桌面拷一份。
    # muse-dev 没有 ZhiHao 桌面写权限时这一步只告警、不让打包失败（先跑一次“允许 muse-dev 写桌面”脚本开权限）。
    $zhihaoDest = Join-Path 'C:\Users\ZhiHao\Desktop' 'MlioNix_0.1.0-beta.75_x64-setup.exe'
    if ($dest -ne $zhihaoDest) {
        try {
            Copy-Item -Force $src.FullName $zhihaoDest
            Write-Host "已同步一份到 ZhiHao 桌面：$zhihaoDest" -ForegroundColor Green
        } catch {
            Write-Host '没能拷到 ZhiHao 桌面（muse-dev 还没有写权限），安装包先只在当前用户桌面。' -ForegroundColor Yellow
        }
    }
    $pkg = Get-Item $dest
    Write-Host "`n全部完成！安装包：$($pkg.FullName)，$([math]::Round($pkg.Length / 1MB, 2)) MB，$($pkg.LastWriteTime)" -ForegroundColor Green
    Write-Host '装这个新包后，被控粘贴 baidu.com 再回车应该能跟着打开了。' -ForegroundColor Green
}
catch {
    Write-Host "`n出错停住了：$($_.Exception.Message)" -ForegroundColor Red
    Write-Host '完整日志在 run-o10-fix.log，把报错那段发我就行。' -ForegroundColor Yellow
    exit 1
}
finally {
    Stop-Transcript | Out-Null
    Read-Host '按回车退出'
}
