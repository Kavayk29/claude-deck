"""Run with: .venv\\Scripts\\python.exe -m unittest"""
import unittest

from guard import judge
from jarvis import GOODBYE, news, pick
from voice import after_name, speakable


class Guard(unittest.TestCase):
    def check(self, expected, tool, **data):
        verdict = judge(tool, data)
        self.assertEqual(verdict and verdict[0], expected, f'{tool} {data}')

    def test_everyday_work_is_left_alone(self):
        for command in ('ls -la', 'Get-ChildItem C:\\Users | Format-Table Name', 'git status', 'git log --oneline', 'gh pr list', 'start chrome https://example.com',
                        'Start-Process notepad', 'curl -s http://localhost:4317/api/state', 'python report.py', 'New-Item -ItemType Directory notes', 'tail -n 50 a.jsonl'):
            self.check(None, 'PowerShell', command=command)
        self.check(None, 'Read', file_path='C:\\Users\\HP\\a.txt')
        self.check(None, 'Write', file_path='C:\\Users\\HP\\a.txt', content='delete me')
        self.check(None, 'mcp__claude_ai_Gmail__search_threads', query='x')
        self.check(None, 'mcp__claude_ai_vidIQ_for_Claude__vidiq_channel_stats')

    def test_risky_work_needs_a_click(self):
        for command in ('rm -rf x', 'cd a && rm b.txt', 'Remove-Item x', 'Get-ChildItem | Remove-Item', 'cmd /c del x', 'git push origin main', 'git -C x reset --hard',
                        'gh repo delete x', 'gh pr create', 'curl -X POST http://x', 'curl -d a=1 http://x', 'Invoke-RestMethod http://x -Method Post', 'shutdown /s',
                        'python -c "import shutil; shutil.rmtree(1)"', 'powershell -enc AAAA', 'winget install x', 'pip install x', 'Stop-Process -Name chrome',
                        'find . -name x -delete', 'claude -p hi', 'reg add HKCU\\x', 'echo x > C:/Users/HP/claude-deck/jarvis/guard.py'):
            self.check('ask', 'Bash', command=command)
        self.check('ask', 'Edit', file_path='C:\\Users\\HP\\.claude\\settings.json')
        self.check('ask', 'Write', file_path='C:/Users/HP/claude-deck/jarvis/guard.py')
        for tool in ('send_message', 'reply', 'create_draft', 'trash_thread', 'forward'):
            self.check('ask', f'mcp__claude_ai_Gmail__{tool}')
        self.check('ask', 'mcp__claude_ai_vidIQ_for_Claude__vidiq_generate_video')
        self.check('ask', 'mcp__x__brand_new_tool')

    def test_it_cannot_approve_itself(self):
        self.check('deny', 'Bash', command='curl -s http://127.0.0.1:4318/api/events')


class News(unittest.TestCase):
    def test_finished_and_needs_you(self):
        known, at = {}, lambda status: [{'id': 'a', 'name': 'Gravity Gap', 'status': status}]
        self.assertEqual(news(known, at('busy'), 0), [])
        self.assertEqual(news(known, at('busy'), 50), [])
        self.assertEqual(news(known, at('idle'), 100), ['Sir, Gravity Gap has finished.'])
        self.assertEqual(news(known, at('busy'), 110), [])
        self.assertEqual(news(known, at('idle'), 115), [])  # a quick reply is not news
        self.assertEqual(news(known, at('waiting'), 120), ['Sir, Gravity Gap needs you.'])
        self.assertEqual(news(known, at('waiting'), 130), [])


class Words(unittest.TestCase):
    def test_name(self):
        self.assertEqual(after_name('Hey Jarvis, what is up?'), 'what is up?')
        self.assertEqual(after_name('so then. Hey, Jarvis.'), '')
        self.assertIsNone(after_name('The service was nice, Travis.'))

    def test_pick(self):
        options = ['Resume 2026.docx', 'Resume old.docx', 'Neither']
        self.assertEqual(pick('the second one', options), 'Resume old.docx')
        self.assertEqual(pick('neither', options), 'Neither')
        self.assertEqual(pick('the one from my Downloads folder please', options), 'the one from my Downloads folder please')

    def test_goodbye(self):
        for text in ('Thank you.', "That's all, Jarvis.", 'Okay, thanks.', 'Bye bye!', 'No, that is all.'):
            self.assertTrue(GOODBYE.fullmatch(text), text)
        for text in ('Yes', 'Okay', 'No', 'Thank the team by email', 'What is that?', 'thanks, now open Chrome'):
            self.assertIsNone(GOODBYE.fullmatch(text), text)

    def test_only_the_summary_is_spoken(self):
        self.assertEqual(speakable('**Done**, sir.\n---\n- long list'), 'Done, sir.')


if __name__ == '__main__':
    unittest.main()
