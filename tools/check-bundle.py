"""Offline XPI identity check. Mozilla's signature and store comparison remain separate release checks."""
import json
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]


def check(path, version):
    expected = json.loads((root / 'shared/ext-ids.json').read_bytes())['firefox']['id']
    current = json.loads((root / 'ext/manifest.json').read_bytes())['version']
    with zipfile.ZipFile(path) as archive:
        paths = archive.namelist()
        if len(paths) != len(set(paths)) or archive.testzip() is not None:
            raise ValueError('Duplicate or damaged XPI entry')
        manifest = json.loads(archive.read('manifest.json'))
        actual = manifest['version']
        if actual != version or actual != current:
            raise ValueError(f'Firefox version mismatch (bundled {actual}, agent {version}, extension {current})')
        if manifest['browser_specific_settings']['gecko']['id'] != expected:
            raise ValueError('Unexpected Firefox extension ID')
        if not {'META-INF/mozilla.rsa', 'META-INF/mozilla.sf'}.issubset(paths):
            raise ValueError('Missing Firefox signing metadata')


if __name__ == '__main__':
    try:
        check(*sys.argv[1:])
    except (OSError, KeyError, ValueError, TypeError, zipfile.BadZipFile) as exc:
        sys.exit(f'Packaging stopped. {exc}. See signed/README.md.')
