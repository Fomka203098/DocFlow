param([switch]$SkipOcr)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$mainVenv = Join-Path $root '.venv\Scripts\python.exe'
$ocrVenv = Join-Path $root 'tools\paddleocr-env\Scripts\python.exe'

if (-not (Get-Command py -ErrorAction SilentlyContinue)) {
    throw 'Python Launcher (py.exe) не найден. Установите Python 3.12 и запустите SETUP.cmd снова.'
}

function Invoke-Python([string]$python, [string[]]$arguments) {
    & $python @arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Команда Python завершилась с ошибкой: $($arguments -join ' ')"
    }
}

if (-not (Test-Path -LiteralPath $mainVenv)) {
    Write-Output 'Создаю основное окружение Python 3.12...'
    Invoke-Python 'py' @('-3.12', '-m', 'venv', (Join-Path $root '.venv'))
}
Write-Output 'Устанавливаю зависимости DocFlow...'
Invoke-Python $mainVenv @('-m', 'pip', 'install', '-r', (Join-Path $root 'requirements.txt'))

if (-not $SkipOcr) {
    if (-not (Test-Path -LiteralPath $ocrVenv)) {
        Write-Output 'Создаю отдельное окружение PaddleOCR 3.12...'
        New-Item -ItemType Directory -Force -Path (Join-Path $root 'tools') | Out-Null
        Invoke-Python 'py' @('-3.12', '-m', 'venv', (Join-Path $root 'tools\paddleocr-env'))
    }
    Write-Output 'Устанавливаю PaddleOCR и PaddlePaddle...'
    Invoke-Python $ocrVenv @('-m', 'pip', 'install', '-r', (Join-Path $root 'requirements-ocr.txt'))
}

$assetDir = Join-Path $root 'tools\assets'
$assetParts = @(Get-ChildItem -LiteralPath $assetDir -Filter 'docflow-assets.zip.part-*' -File -ErrorAction SilentlyContinue | Sort-Object Name)
if ($assetParts.Count -gt 0) {
    Write-Output 'Собираю Cloudflared и OCR-модели из файлов репозитория...'
    $assetZip = Join-Path $assetDir 'docflow-assets.zip'
    $stream = [IO.File]::Open($assetZip, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        foreach ($part in $assetParts) {
            $bytes = [IO.File]::ReadAllBytes($part.FullName)
            $stream.Write($bytes, 0, $bytes.Length)
        }
    } finally {
        $stream.Dispose()
    }
    Expand-Archive -LiteralPath $assetZip -DestinationPath (Join-Path $root 'tools') -Force
    Remove-Item -LiteralPath $assetZip -Force
}

$requiredModels = @(
    (Join-Path $root 'tools\paddleocr-models\PP-OCRv5_mobile_det\inference.pdiparams'),
    (Join-Path $root 'tools\paddleocr-models\eslav_PP-OCRv5_mobile_rec\inference.pdiparams')
)
foreach ($model in $requiredModels) {
    if (-not (Test-Path -LiteralPath $model)) {
        throw "Не найдена OCR-модель: $model"
    }
}

Write-Output ''
Write-Output 'Готово. Для запуска:'
Write-Output '1. Откройте LM Studio, загрузите qwen3.5-4b и включите сервер на порту 1234.'
Write-Output '2. Запустите START.cmd.'
if ($SkipOcr) { Write-Output 'PaddleOCR пропущен по параметру -SkipOcr; изображения будут передаваться модели напрямую.' }

