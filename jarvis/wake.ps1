# Listens offline for "Hey Jarvis" with Windows' own recognizer. Prints: WAKE <confidence> <seconds of speech>
param([string]$Wav, [int]$Parent)
Add-Type -AssemblyName System.Speech
$engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine ([Globalization.CultureInfo]'en-US')
foreach ($tail in $false, $true) {
  $b = New-Object System.Speech.Recognition.GrammarBuilder
  $b.Culture = $engine.RecognizerInfo.Culture
  $b.Append((New-Object System.Speech.Recognition.Choices @('hey','hi','hello','okay')))
  $b.Append('jarvis')
  if ($tail) { $b.AppendDictation() }   # "Hey Jarvis, what is..." said in one breath
  $engine.LoadGrammar((New-Object System.Speech.Recognition.Grammar $b))
}
if ($Wav) { $engine.SetInputToWaveFile($Wav) } else { $engine.SetInputToDefaultAudioDevice() }
$null = Register-ObjectEvent $engine SpeechRecognized -SourceIdentifier heard
$null = Register-ObjectEvent $engine RecognizeCompleted -SourceIdentifier done
$engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
[Console]::Out.WriteLine('READY'); [Console]::Out.Flush()
while ($true) {
  $e = Wait-Event -Timeout 3
  if ($Parent -and -not (Get-Process -Id $Parent -ErrorAction SilentlyContinue)) { break }   # never outlive Jarvis
  if (-not $e) { continue }
  Remove-Event -EventIdentifier $e.EventIdentifier
  if ($e.SourceIdentifier -eq 'done') { break }
  $r = $e.SourceEventArgs.Result
  [Console]::Out.WriteLine([string]::Format([Globalization.CultureInfo]::InvariantCulture, 'WAKE {0:0.00} {1:0.0}', $r.Words[1].Confidence, $r.Audio.Duration.TotalSeconds))
  [Console]::Out.Flush()
}
