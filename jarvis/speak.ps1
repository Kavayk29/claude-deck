# Turns text into speech with the voices installed in Windows.
# In:  <voice>|<speed>|<base64 text>    Out: <base64 wav>
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
$asTask = [WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }
$asTask = $asTask.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
$synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$voices = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
[Console]::Out.WriteLine(($voices | ForEach-Object DisplayName) -join '|'); [Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $name, $speed, $text = $line.Split('|')
    $voice = $voices | Where-Object DisplayName -eq $name
    if ($voice) { $synth.Voice = $voice }
    $synth.Options.SpeakingRate = [double]::Parse($speed, [Globalization.CultureInfo]::InvariantCulture)
    $task = $asTask.Invoke($null, @($synth.SynthesizeTextToStreamAsync([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($text)))))
    $task.Wait()
    $out = New-Object IO.MemoryStream
    [IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($task.Result).CopyTo($out)
    [Console]::Out.WriteLine([Convert]::ToBase64String($out.ToArray()))
  } catch { [Console]::Out.WriteLine('') }
  [Console]::Out.Flush()
}
