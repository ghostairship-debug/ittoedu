import { promises as fs } from 'node:fs'
import path from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { runPythonProcess } from '../compute/nativePythonProcess'
import { WordPreviewError } from './WordPreviewError'
import type { WordPreviewConversionInput, WordPreviewConverter } from './WordPreviewService'

interface WordOwner { pid: number; startedTicks: string; confirmed: boolean }
interface NativeState {
  status: 'starting' | 'running' | 'unavailable' | 'converted' | 'failed' | 'cancelled'
  priorPids?: number[]
  owner?: WordOwner
  settled?: boolean
  version?: string
  reason?: string
  failurePhase?: string
}

// The COM reason can contain paths and document text. Expose only known steps.
const failureSteps = new Map([
  ['availability', '启动 Word'], ['ownership', '检查独立实例'], ['candidate', '查找独立进程'],
  ['bootstrap-open', '打开空白验证副本'], ['bootstrap-window', '读取验证窗口'],
  ['window-owner', '确认窗口与进程归属'], ['owned', '配置只读预览'],
  ['open', '打开文稿副本'], ['export', '打印导出'], ['cleanup', '清理独立进程'],
])

/** Thrown only after the helper and any confirmed owner have settled. */
export class NativeWordPreviewFailure extends WordPreviewError {
  readonly step: string
  constructor(phase?: string) {
    super('conversion')
    this.step = failureSteps.get(phase ?? '') ?? '处理文稿'
  }
}

// The COM document API runs in a disposable PowerShell process. Word is a DCOM
// server, so killing PowerShell's child tree alone is not a Word cleanup.
const nativeScript = String.raw`param(
  [ValidateSet('Convert','Cleanup')][string]$Mode='Convert',
  [Parameter(Mandatory=$true)][string]$StateFile,
  [string]$SourceFile,[string]$OutputFile,[string]$BootstrapFile,[string]$CancelFile,
  [string]$CleanupFile
)
$ErrorActionPreference='Stop'
function Write-Json($filename,$value) {
  $temporary=$filename+'.tmp'
  [IO.File]::WriteAllText($temporary,($value|ConvertTo-Json -Depth 12),[Text.UTF8Encoding]::new($false))
  if([IO.File]::Exists($filename)){[IO.File]::Replace($temporary,$filename,[System.Management.Automation.Language.NullString]::Value)}else{[IO.File]::Move($temporary,$filename)}
}
function Owned-Process($state) {
  $priorKnown=if($state -is [Collections.IDictionary]){$state.Contains('priorPids')}else{$null -ne $state.PSObject.Properties['priorPids']}
  if(-not $priorKnown -or -not $state.owner -or -not $state.owner.confirmed -or [int]$state.owner.pid -le 0 -or @($state.priorPids) -contains [int]$state.owner.pid){throw 'Word process ownership was not established.'}
  $candidate=Get-Process -Id ([int]$state.owner.pid) -ErrorAction SilentlyContinue
  if($null -eq $candidate){return $null}
  if($candidate.ProcessName -ine 'WINWORD' -or $candidate.StartTime.ToUniversalTime().Ticks.ToString() -cne [string]$state.owner.startedTicks){return $null}
  return $candidate
}
function Stop-Owned($state) {
  $candidate=Owned-Process $state
  if($null -ne $candidate){
    try{Stop-Process -Id $candidate.Id -Force -ErrorAction Stop}catch{if($null -ne (Owned-Process $state)){throw}}
    if($null -ne (Owned-Process $state) -and -not $candidate.WaitForExit(5000)){throw 'The owned Word process has not exited.'}
  }
  return $true
}
if($Mode -eq 'Cleanup'){
  try {
    $state=Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8|ConvertFrom-Json
    $settled=Stop-Owned $state
    Write-Json $CleanupFile @{settled=$settled;pid=$state.owner.pid}
    exit 0
  }catch{
    Write-Json $CleanupFile @{settled=$false;reason=$_.Exception.Message}
    exit 1
  }
}
function Release-Com($value){if($null -ne $value -and [Runtime.InteropServices.Marshal]::IsComObject($value)){[void][Runtime.InteropServices.Marshal]::ReleaseComObject($value)}}
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class NativeWordPreviewWindow{[DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);}'
$prior=@(Get-Process WINWORD -ErrorAction SilentlyContinue|ForEach-Object{$_.Id})
$record=[ordered]@{status='starting';phase='availability';priorPids=$prior;candidate=$null;owner=$null;settled=$false;version=$null;reason=$null;failurePhase=$null}
$word=$null;$document=$null;$bootstrap=$null;$owned=$false
$applicationValues=@{};$optionValues=@{};$wordOptions=$null
Write-Json $StateFile $record
try{
  if(Test-Path -LiteralPath $CancelFile){$record.status='cancelled';$record.settled=$true}
  else{
    $class=[Type]::GetTypeFromProgID('Word.Application',$false)
    if($null -eq $class){$record.status='unavailable';$record.reason='Word.Application is not registered.';$record.settled=$true}
    else{
      $createdAfter=[DateTime]::UtcNow
      try{$word=[Activator]::CreateInstance($class)}catch{$record.status='unavailable';$record.reason='Word.Application could not be activated.';$record.settled=$true}
      if($null -ne $word){
        $record.status='running';$record.phase='ownership'
        if([int]$word.Documents.Count -ne 0){throw 'Word COM instance already has documents; it was not changed or quit.'}
        $window=0
        try{$window=[long]$word.Hwnd}catch{}
        if($window -eq 0){
          # Application.Hwnd is not dependable in all Word versions. Reuse the
          # existing native acceptance pattern: one new PID candidate plus a
          # known macro-free, link-free readonly bootstrap document HWND.
          $record.phase='candidate'
          $candidates=@(Get-Process WINWORD -ErrorAction SilentlyContinue|Where-Object{$prior -notcontains $_.Id -and $_.StartTime.ToUniversalTime() -ge $createdAfter.AddSeconds(-2)})
          if($candidates.Count -ne 1){throw 'Word did not provide one attributable new process; existing processes were not changed or quit.'}
          if([int]$word.Documents.Count -ne 0){throw 'Documents appeared before the bootstrap ownership probe.'}
          # Diagnostic only: this candidate never grants cleanup permission.
          # Do not publish another state file until owner attribution succeeds.
          $record.candidate=@{pid=[int]$candidates[0].Id;startedTicks=$candidates[0].StartTime.ToUniversalTime().Ticks.ToString();confirmed=$false}
          $record.phase='bootstrap-open'
          $bootstrap=$word.Documents.Open($BootstrapFile,$false,$true,$false)
          $record.phase='bootstrap-window'
          # The hidden window can be created after Open returns. Wait only for
          # that window, without reopening anything or guessing which PID to own.
          for($attempt=0;$attempt -lt 10 -and $window -eq 0;$attempt++){
            if($attempt -gt 0){Start-Sleep -Milliseconds 100}
            try{$window=[long]$bootstrap.ActiveWindow.Hwnd}catch{}
          }
          if($window -eq 0){throw 'The bootstrap window was not ready.'}
        }
        $record.phase='window-owner'
        [uint32]$wordPid=0
        [void][NativeWordPreviewWindow]::GetWindowThreadProcessId([IntPtr]$window,[ref]$wordPid)
        $process=Get-Process -Id ([int]$wordPid) -ErrorAction Stop
        if($wordPid -le 0 -or $prior -contains [int]$wordPid -or $process.ProcessName -ine 'WINWORD' -or $process.StartTime.ToUniversalTime() -lt $createdAfter.AddSeconds(-2)){throw 'The Word document does not belong to a new isolated process.'}
        if($null -ne $bootstrap -and [int]$candidates[0].Id -ne [int]$wordPid){throw 'The Word bootstrap belongs to a different process than its new candidate.'}
        $record.owner=@{pid=[int]$wordPid;startedTicks=$process.StartTime.ToUniversalTime().Ticks.ToString();confirmed=$true}
        $owned=$true;$record.version=[string]$word.Version;$record.phase='owned'
        Write-Json $StateFile $record
        if($null -ne $bootstrap){$bootstrap.Close(0);Release-Com $bootstrap;$bootstrap=$null}
        if(Test-Path -LiteralPath $CancelFile){$record.status='cancelled'}
        else{
          foreach($name in @('AutomationSecurity','DisplayAlerts','Visible')){$applicationValues[$name]=$word.$name}
          $word.AutomationSecurity=3;$word.DisplayAlerts=0;$word.Visible=$false
          $wordOptions=$word.Options
          foreach($name in @('UpdateLinksAtOpen','UpdateLinksAtPrint','UpdateFieldsAtPrint','SaveNormalPrompt')){$optionValues[$name]=$wordOptions.$name;$wordOptions.$name=$false}
          $record.phase='open';Write-Json $StateFile $record
          # Reuse the native acceptance's working four-argument COM binding:
          # ConfirmConversions=false, ReadOnly=true, AddToRecentFiles=false.
          $document=$word.Documents.Open($SourceFile,$false,$true,$false)
          if(-not (Test-Path -LiteralPath $CancelFile)){
            $record.phase='export';Write-Json $StateFile $record
            if ([IO.Path]::GetExtension($OutputFile) -eq '.docx') {
              # wdFormatXMLDocument writes a macro-free copy.
              $document.SaveAs2($OutputFile,12,$false,[Type]::Missing,$false)
            } else {
              $document.Repaginate()
              $document.ExportAsFixedFormat($OutputFile,17,$false)
            }
            if(-not (Test-Path -LiteralPath $OutputFile) -or (Get-Item -LiteralPath $OutputFile).Length -le 0){throw 'Word did not create the output copy.'}
            $record.status=if(Test-Path -LiteralPath $CancelFile){'cancelled'}else{'converted'}
          }else{$record.status='cancelled'}
        }
      }
    }
  }
}catch{$record.status='failed';$record.reason=$_.Exception.Message;$record.failurePhase=$record.phase}
finally{
  if($null -ne $bootstrap){try{$bootstrap.Close(0)}catch{};Release-Com $bootstrap}
  if($null -ne $document){try{$document.Close(0)}catch{};Release-Com $document}
  if($owned){
    foreach($name in @($optionValues.Keys)){try{$wordOptions.$name=$optionValues[$name]}catch{}}
    foreach($name in @($applicationValues.Keys)){try{$word.$name=$applicationValues[$name]}catch{}}
    # Mark only this isolated instance's Normal template unchanged. Never save
    # it, an original file or any document, even on Quit or cancellation.
    try{$word.NormalTemplate.Saved=$true}catch{}
    try{$word.Quit(0)}catch{}
  }
  Release-Com $wordOptions;Release-Com $word
  [GC]::Collect();[GC]::WaitForPendingFinalizers()
  if($owned){
    try{
      $remaining=Owned-Process $record
      if($null -ne $remaining -and -not $remaining.WaitForExit(1500)){[void](Stop-Owned $record)}
      $record.settled=$true
    }catch{$record.status='failed';$record.failurePhase='cleanup';$record.reason='The owned Word process could not be settled.';$record.settled=$false}
  }
  $record.phase='complete';Write-Json $StateFile $record
}
`

async function readState(filename: string): Promise<NativeState | undefined> {
  try { return JSON.parse(await fs.readFile(filename, 'utf8')) as NativeState } catch { return undefined }
}
function confirmedOwner(state: NativeState | undefined): state is NativeState & { owner: WordOwner } {
  return state?.owner?.confirmed === true && Array.isArray(state.priorPids) && Number.isSafeInteger(state.owner.pid) && state.owner.pid > 0
    && /^\d+$/.test(state.owner.startedTicks) && !state.priorPids?.includes(state.owner.pid)
}

type NativeWordPreviewOptions = {
  /** Only the legacy import service requests a DOCX in its disposable directory. */
  format?: 'pdf' | 'docx'
  run?: typeof runPythonProcess
  log?(line: string): void
}
type NativeWordPreviewResult = Awaited<ReturnType<WordPreviewConverter>> | null
let nativeWordTail: Promise<void> = Promise.resolve()

/** One host owns one native Word lifecycle at a time. Word's fallback HWND
 * attribution requires an isolated new-process candidate, including on refresh. */
export async function tryNativeWordPreview(input: WordPreviewConversionInput, options: NativeWordPreviewOptions = {}): Promise<NativeWordPreviewResult> {
  input.signal?.throwIfAborted()
  if (process.platform !== 'win32') return null
  let entered = false
  const operation = nativeWordTail.catch(() => undefined).then(() => {
    input.signal?.throwIfAborted()
    entered = true
    return runNativeWordPreview(input, options)
  })
  // The tail follows actual process settlement, never the early rejection of a
  // queued caller. An aborted queued request must not activate Word later.
  nativeWordTail = operation.then(() => undefined, () => undefined)
  return new Promise<NativeWordPreviewResult>((resolve, reject) => {
    const abort = () => { if (!entered) reject(input.signal?.reason) }
    input.signal?.addEventListener('abort', abort, { once: true })
    if (input.signal?.aborted) abort()
    void operation.then(resolve, reject).finally(() => input.signal?.removeEventListener('abort', abort))
  })
}

/** Once activated, a conversion/ownership failure is an actual failure;
 * only registration/activation unavailability returns null. */
async function runNativeWordPreview(input: WordPreviewConversionInput, options: NativeWordPreviewOptions): Promise<NativeWordPreviewResult> {
  input.signal?.throwIfAborted()
  const run = options.run ?? runPythonProcess
  const directory = await fs.mkdtemp(path.join(path.dirname(input.sourcePath), 'native-word-'))
  const script = path.join(directory, 'preview.ps1'), stateFile = path.join(directory, 'state.json')
  const cancelFile = path.join(directory, 'cancel'), cleanupFile = path.join(directory, 'cleanup.json')
  const bootstrap = path.join(directory, 'bootstrap.docx'), output = path.join(input.outputDirectory, options.format === 'docx' ? 'document.docx' : 'document.pdf')
  await fs.writeFile(script, '\ufeff' + nativeScript, 'utf8')
  await fs.writeFile(bootstrap, zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="main" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>'),
  }))
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const common = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]
  const controller = new AbortController()
  let cancellationWrite: Promise<void> | undefined
  let cancellationWriteError: unknown
  const cancel = () => {
    // Marker failure cannot skip settling the already activated COM owner.
    // Keep this promise fulfilled so neither the poll nor finally short-circuits.
    cancellationWrite ??= Promise.resolve().then(() => fs.writeFile(cancelFile, 'cancel', 'utf8'))
      .catch(error => { cancellationWriteError = error })
  }
  input.signal?.addEventListener('abort', cancel, { once: true })
  if (input.signal?.aborted) cancel()
  let outcome: { result?: Awaited<ReturnType<typeof runPythonProcess>>; error?: unknown } | undefined
  const operation = run(powershell, [...common, '-Mode', 'Convert', '-StateFile', stateFile,
    '-SourceFile', input.sourcePath, '-OutputFile', output, '-BootstrapFile', bootstrap, '-CancelFile', cancelFile],
  { signal: controller.signal, log: options.log }).then(result => { outcome = { result } }, error => { outcome = { error } })
  let cleaned = false
  const cleanOwner = async (state: NativeState) => {
    if (!confirmedOwner(state)) throw new WordPreviewError('conversion')
    const result = await run(powershell, [...common, '-Mode', 'Cleanup', '-StateFile', stateFile, '-CleanupFile', cleanupFile])
    const receipt = await fs.readFile(cleanupFile, 'utf8').then(value => JSON.parse(value) as { settled?: boolean }).catch(() => undefined)
    if (result.code !== 0 || receipt?.settled !== true) throw new WordPreviewError('conversion')
    cleaned = true
  }
  let cancellationCleanupError: unknown
  try {
    // During COM activation ownership may not yet be published. Do not kill
    // PowerShell at that point and orphan an untracked DCOM server. A cancelled
    // activation finishes attribution (using only the safe bootstrap), then
    // publishes its isolated PID or exits unavailable.
    while (!outcome) {
      if (input.signal?.aborted) {
        const state = await readState(stateFile)
        if (!cleaned && confirmedOwner(state)) {
          await cleanOwner(state)
          controller.abort(input.signal.reason)
        }
      }
      await Promise.race([operation, new Promise<void>(resolve => setTimeout(resolve, 50))])
    }
    await operation
  } catch (error) {
    cancellationCleanupError = error
  } finally {
    input.signal?.removeEventListener('abort', cancel)
    // A failed emergency cleanup must not abandon a still-running COM owner.
    // Let the original script finish its own finally before the final check.
    if (!outcome) { if (cleaned) controller.abort(input.signal?.reason); await operation }
    const state = await readState(stateFile)
    if (!cleaned && confirmedOwner(state) && !state.settled) await cleanOwner(state)
    await cancellationWrite
    // The existing WordPreviewService owns this entire invocation directory.
    // It may clean scratch only after both our PS process and Word have settled.
  }
  if (cancellationWriteError) try { options.log?.('Word preview cancellation marker could not be written; process settlement completed before returning.') } catch { /* Diagnostics must not replace the cancellation/error. */ }
  input.signal?.throwIfAborted()
  if (cancellationWriteError) throw cancellationWriteError
  const state = await readState(stateFile)
  if (cancellationCleanupError && !cleaned && !state?.settled) throw cancellationCleanupError
  if (outcome?.error || outcome?.result?.code !== 0) throw new WordPreviewError('conversion')
  if (state?.status === 'unavailable' && !state.owner) {
    options.log?.(state.reason ?? 'Microsoft Word is unavailable')
    return null
  }
  if (state?.status === 'failed' && (!state.owner || state.settled || cleaned)) {
    const failure = new NativeWordPreviewFailure(state.failurePhase)
    options.log?.(`Microsoft Word 在“${failure.step}”时失败。`)
    throw failure
  }
  if (state?.status !== 'converted' || !confirmedOwner(state) || (!state.settled && !cleaned) || !state.version)
    throw new WordPreviewError('conversion')
  const converted = await fs.stat(output).catch(() => undefined)
  if (!converted?.isFile() || converted.size === 0) throw new WordPreviewError('conversion')
  return { engine: { name: 'Microsoft Word', version: state.version } }
}
