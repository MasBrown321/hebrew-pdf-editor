"""Write the AltStore-style source file. Usage: make_source.py <ipa> <owner/repo> <version> <out.json>"""
import datetime, json, os, sys
ipa, repo, version, out = sys.argv[1:]
owner, name = repo.split('/')
site = 'https://pdf.heycecil.com'
url = f'https://github.com/{repo}/releases/download/v{version}/HebrewPDF.ipa'
size, date = os.path.getsize(ipa), datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
about = 'Edit text in Hebrew PDFs, scans and photos without scrambling it. Files stay on your device.'
app = dict(name='Hebrew PDF', bundleIdentifier='io.github.masbrown321.hebrewpdf', developerName=owner,
           subtitle='Hebrew PDF text editor', localizedDescription=about, iconURL=f'{site}/icon.png', tintColor='#FFE600',
           version=version, versionDate=date, versionDescription='Latest build', downloadURL=url, size=size,
           versions=[dict(version=version, date=date, localizedDescription='Latest build', downloadURL=url, size=size, minOSVersion='16.4')],
           appPermissions=dict(entitlements=[], privacy={}))
json.dump(dict(name='Hebrew PDF', identifier='io.github.masbrown321.source', subtitle=about, iconURL=f'{site}/icon.png',
               website=site, apps=[app], news=[]), open(out, 'w'), indent=2)
