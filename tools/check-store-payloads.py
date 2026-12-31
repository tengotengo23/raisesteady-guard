"""Release gate. Compare the installed store builds with both fresh ZIPs, in dist or in the given folder."""
import io
import json
from pathlib import Path
import subprocess
import sys
import urllib.parse
import zipfile

root = Path(__file__).resolve().parents[1]
ids = json.loads((root / 'shared/ext-ids.json').read_text())
version = json.loads((root / 'ext/manifest.json').read_text())['version']
chrome = 'https://clients2.google.com/service/update2/crx'
fresh = Path(sys.argv[1]) if len(sys.argv) > 1 else root / 'dist'


def get(url):
    return subprocess.check_output(['curl', '--proto', '=https', '--proto-redir', '=https',
                                    '-fsSL', '--max-time', '60', '--retry', '1', url])


def contents(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        if len(set(names)) != len(names) or any('..' in Path(n).parts or n.startswith('/') for n in names):
            raise ValueError('Unexpected archive paths')
        return {n: z.read(n) for n in names if not n.endswith('/')}


def compare(browser, raw):
    expected = contents((fresh / f'raisesteady-guard-{version}-{browser}.zip').read_bytes())
    received = contents(raw)
    metadata = 'META-INF/' if browser == 'firefox' else '_metadata/'
    extras = received.keys() - expected.keys()
    if not extras or any(not n.startswith(metadata) for n in extras):
        raise ValueError(f'{browser} unexpected store metadata')
    manifest = json.loads(received.pop('manifest.json'))
    if browser == 'chromium' and manifest.pop('update_url', None) != chrome:
        raise ValueError('Unexpected Chrome update endpoint')
    if manifest.get('version') != version or manifest != json.loads(expected.pop('manifest.json')):
        raise ValueError(f'{browser} manifest differs from {version}')
    for name, payload in expected.items():
        if payload != received.get(name):
            raise ValueError(f'{browser} differs at {name}')
    print(browser, version, len(expected) + 1, 'files match')


def main():
    firefox = ids['firefox']
    bundled = (root / 'signed/raisesteady-guard-firefox.xpi').read_bytes()
    manifest = json.loads(contents(bundled)['manifest.json'])
    if manifest['browser_specific_settings']['gecko']['id'] != firefox['id'] or manifest['version'] != version:
        raise SystemExit(f"Bundled Firefox {manifest['version']} does not match Guard {version} and its ID")
    installed = get(f"https://addons.mozilla.org/firefox/downloads/latest/{firefox['amoSlug']}/latest.xpi")
    if installed != bundled:
        raise SystemExit('Bundled Firefox differs from the public installer endpoint')
    compare('firefox', installed)
    for client in ['131.0.0.0', '150.0.0.0']:
        query = urllib.parse.urlencode(dict(acceptformat='crx2,crx3', prodversion=client,
                                           response='redirect', x='id='+ids['chromium']['chromeStoreId']+'&uc'))
        raw = get(chrome+'?'+query)
        if not raw.startswith(b'Cr24'):
            raise SystemExit('Chrome package unavailable')
        compare('chromium', raw)


if __name__ == '__main__':
    main()
