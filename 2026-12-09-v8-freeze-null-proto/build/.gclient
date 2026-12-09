solutions = [
  {
    "name": "v8",
    "url": "https://chromium.googlesource.com/v8/v8.git@7591f7e1344673e993bdabb1b15cc016b3898ae1",
    "deps_file": "DEPS",
    "managed": False,
    "custom_deps": {
      # test262 のデータは今回使わないので取らない
      "v8/test/test262/data": None,
    },
    "custom_vars": {},
  },
]
