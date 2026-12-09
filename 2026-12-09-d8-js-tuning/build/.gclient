solutions = [
  {
    "name": "v8",
    "url": "https://chromium.googlesource.com/v8/v8.git@7591f7e1344673e993bdabb1b15cc016b3898ae1",
    "deps_file": "DEPS",
    "managed": False,
    "custom_deps": {
      # test262 のデータ (約 5 万ファイル) は取らない。test262 も流すならこの行を消す
      "v8/test/test262/data": None,
    },
    "custom_vars": {},
  },
]
