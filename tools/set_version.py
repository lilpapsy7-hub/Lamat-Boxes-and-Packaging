"""Stamp a version (like 0.0.2) into the app and the .exe's file details: python tools/set_version.py 0.0.2"""
import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
v = sys.argv[1].lstrip("vV")
nums = [int(x) for x in v.split(".")] + [0] * 4
init = root / "shopsales" / "__init__.py"
init.write_text(re.sub(r'__version__ = "[^"]*"', f'__version__ = "{v}"', init.read_text()))
info = root / "version_info.txt"
t = info.read_text()
t = re.sub(r"filevers=\([^)]*\)", f"filevers=({nums[0]}, {nums[1]}, {nums[2]}, 0)", t)
t = re.sub(r"prodvers=\([^)]*\)", f"prodvers=({nums[0]}, {nums[1]}, {nums[2]}, 0)", t)
t = re.sub(r"StringStruct\('(File|Product)Version', '[^']*'\)", lambda m: f"StringStruct('{m.group(1)}Version', '{v}')", t)
info.write_text(t)
print("version", v)
