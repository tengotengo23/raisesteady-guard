"""Verification branch only: signs a second person in to this computer over remote
desktop and keeps the session open until the stop file exists, five minutes at most.

  python rdp.py USER PASSWORD-FILE STOP-FILE LOG-FILE
"""
import asyncio
import os
import sys
import time
from urllib.parse import quote

from aardwolf.commons.factory import RDPConnectionFactory
from aardwolf.commons.iosettings import RDPIOSettings

user, password_file, stop, log = sys.argv[1:5]


def say(text):
    with open(log, 'a', encoding='utf-8') as f:
        f.write(time.strftime('%H:%M:%S ') + text + '\n')


async def main():
    with open(password_file, encoding='utf-8-sig') as f:
        password = f.read().strip()
    settings = RDPIOSettings()
    settings.channels = []
    settings.video_width, settings.video_height = 1024, 768
    settings.video_bpp_min, settings.video_bpp_max = 15, 32
    settings.clipboard_use_pyperclip = False
    who = '%s\\%s:%s' % (os.environ['COMPUTERNAME'], user, quote(password, safe=''))
    connection = RDPConnectionFactory.from_url('rdp+ntlm-password://%s@127.0.0.1' % who, settings).get_connection(settings)
    say('connecting')
    _, problem = await asyncio.wait_for(connection.connect(), 90)
    if problem:
        raise problem
    say('connected')
    end = time.time() + 300
    while time.time() < end and not os.path.exists(stop) and not connection.disconnected_evt.is_set():
        await asyncio.sleep(0.5)
    say('ended by the computer' if connection.disconnected_evt.is_set() else 'closing')
    await asyncio.wait_for(connection.terminate(), 20)


try:
    asyncio.run(main())
except BaseException as e:  # whatever it was, the log must say so
    say('failed: %s: %s' % (type(e).__name__, e))
    sys.exit(1)
