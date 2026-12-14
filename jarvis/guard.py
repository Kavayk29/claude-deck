"""Claude Code PreToolUse hook: decides which of Jarvis's actions need a click on screen.

Prints "ask" for anything that deletes, sends, publishes, spends or changes settings, and
"deny" for anything that touches Jarvis's own approval page. Everything else is left to
Claude Code's normal permission mode.
"""
import json
import os
import re
import sys

PORT = os.environ.get('JARVIS_PORT', '4318')
START = r'(?:^|[;&|({\n`"\']|\b(?:sudo|xargs|then|do|else)\s|\s(?:/c|-c|-command)\s)\s*'
RISKY_COMMANDS = re.compile('|'.join([
    START + r'(?:rm|rmdir|rd|del|erase|ri|unlink|shred|mv|move|kill|taskkill|spps|shutdown|logoff|diskpart|runas|format|reg|regedit|schtasks|sc|netsh|bcdedit|icacls|takeown|cipher|msiexec|setx|crontab)(?:\.exe)?\s',
    r'\b(?:Remove|Clear|Stop|Restart|Disable|Uninstall|Move|Rename|Reset|Set)-(?!Location|Variable|Host|Clipboard|StrictMode)\w+|\bFormat-Volume\b',
    r'\b(?:Send-\w+|Register-ScheduledTask|Add-MpPreference|Add-LocalGroupMember|Enable-PSRemoting)\b',
    r'-(?:enc|encodedcommand)\b|\b(?:iex|Invoke-Expression)\b',
    r'\b(?:rmtree|os\.remove|os\.unlink|os\.rmdir|unlinkSync|rmSync|smtplib|SendKeys)\b|\.(?:unlink|Delete|rename)\(',
    r'\bfind\b.*\s-(?:delete|exec)\b',
    r'\bgit\b.*\s(?:push|reset|clean|restore|checkout|rebase|filter-branch|filter-repo|rm)\b',
    r'\bgh\b\s+(?!(?:\w+\s+)?(?:list|view|status|search|diff|checks)\b)',
    r'\b(?:npm|yarn|pnpm)\b.*\bpublish\b|\btwine\b|\bvercel\b|\bnetlify\b',
    r'\b(?:winget|choco|scoop|pip|pip3|npm)(?:\.exe)?\b.*\b(?:install|uninstall|remove|upgrade|update)\b',
    r'\bcurl\b.*\s(?:-X|--request|-d|--data\S*|--json|-F|--form\S*|-T|--upload-file)\b',
    r'\b(?:Invoke-RestMethod|Invoke-WebRequest|irm|iwr|wget)\b.*-(?:Method|Body|InFile|OutFile|-post-\w+)\b',
    r'\b(?:scp|sftp|ftp|rsync|ssh)\s',
    r'\bclaude(?:\.exe)?\s',
]), re.I | re.S)
OWN_FILES = re.compile(r'claude-deck[\\/]+jarvis|[\\/]\.claude[\\/]+(?:settings|hooks|plugins|sessions)|start menu[\\/]+programs[\\/]+startup', re.I)
RISKY_TOOLS = re.compile(r'^(?:Cron(?:Create|Delete)|RemoteTrigger|SendToProject\w*|DesignSync|PushNotification)$')
READ_ONLY = re.compile(r'(?:^|_)(?:get|list|read|search|find|query|view|guide|balance|stats|status|poll|analytics|insights|trends?|transcript|research|discover\w*|outliers?|profile|videos|channels)(?:_|$)')
CHANGES = re.compile(r'(?:^|_)(?:send|reply|forward|create|update|delete|remove|trash|untrash|spam|label|unlabel|publish|post|upload|generate|save|batch|connect|authorize|authenticate|apply|run|agent|edit|compose|enrich)(?:_|$)')


def judge(tool, data):
    """Returns (decision, reason), or None to leave it to Claude Code."""
    text = ' '.join(v for v in data.values() if isinstance(v, str))
    if tool in ('Bash', 'PowerShell', 'Monitor'):
        if re.search(rf'\b{PORT}\b', text):
            return 'deny', "Jarvis's own page is for the user only."
        if RISKY_COMMANDS.search(data.get('command', '')) or OWN_FILES.search(text):
            return 'ask', 'This can delete, send, install or change something.'
        if re.search(r':4317/api/(?!state)', text):
            return 'ask', 'This controls Claude Deck.'
    elif tool in ('Write', 'Edit', 'NotebookEdit'):
        if OWN_FILES.search(os.path.normpath(data.get('file_path') or data.get('notebook_path') or '')):
            return 'ask', 'This changes settings or Jarvis itself.'
    elif RISKY_TOOLS.match(tool):
        return 'ask', 'This sends or schedules something.'
    elif tool.startswith('mcp__'):
        name = tool.rsplit('__', 1)[-1].lower()
        if CHANGES.search(name) or not READ_ONLY.search(name):
            return 'ask', 'This may change something in a connected account.'
    return None


if __name__ == '__main__':
    try:
        call = json.loads(sys.stdin.buffer.read())
        verdict = judge(call['tool_name'], call.get('tool_input') or {})
    except Exception as error:  # when in doubt, ask
        verdict = 'ask', f'The safety check failed: {error}'
    if verdict:
        print(json.dumps({'hookSpecificOutput': {
            'hookEventName': 'PreToolUse', 'permissionDecision': verdict[0], 'permissionDecisionReason': verdict[1]}}))
