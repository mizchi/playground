from html import escape


ENTRIES = {
    "tides": (
        "Reading the tide gauge",
        "The morning crew recorded a spring tide 24 centimeters above the forecast. "
        "A steady onshore wind held water against the seawall until noon.",
        "At the next low tide, compare the gauge with the painted staff beneath the north pier.",
    ),
    "fog": (
        "Fog across the shipping lane",
        "Cold water met warmer air before sunrise. Visibility fell to 300 meters, "
        "and two ferries waited at their berths until the fog cleared.",
        "Record the time at which the red buoy becomes visible from the watch room.",
    ),
    "terns": (
        "Terns return to the breakwater",
        "Volunteers counted 38 common terns carrying sand eels toward the nesting ledge. "
        "The first chicks are expected during the next survey.",
        "Observe from behind the eastern fence to avoid startling the nesting birds.",
    ),
}


def page(title, observation, follow_up):
    links = "\n      ".join(
        f'<li><a href="/entries/{slug}.html">{escape(entry[0])}</a></li>'
        for slug, entry in ENTRIES.items()
    )
    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Harbor Observatory | Field Notes</title>
  <style>
    :root {{ color-scheme: light; font-family: system-ui, sans-serif; color: #16303a; background: #f5f9fa; }}
    body {{ max-width: 44rem; margin: auto; padding: 2rem 1.25rem; line-height: 1.6; }}
    header, footer {{ border-block: 1px solid #b5cdd4; padding: 0.75rem 0; }}
    header a {{ font-weight: 700; }}
    nav ul {{ display: flex; flex-wrap: wrap; gap: 0.5rem 1.5rem; padding: 0; list-style: none; }}
    main {{ padding: 1rem 0 2rem; }}
    a {{ color: #07596d; }}
  </style>
</head>
<body>
  <header>
    <a href="/">Harbor Observatory</a>
    <nav aria-label="Field notes">
      <ul>
      {links}
      </ul>
    </nav>
  </header>
  <main id="main-content">
    <article>
      <h1>{escape(title)}</h1>
      <p>{escape(observation)}</p>
      <section aria-labelledby="follow-up">
        <h2 id="follow-up">Next observation</h2>
        <p>{escape(follow_up)}</p>
      </section>
    </article>
  </main>
  <footer>
    Harbor Observatory field notes are collected by the volunteer watch team.
    <a href="/">Back to the observatory index</a>
  </footer>
</body>
</html>
""".encode("utf-8")


def sample_pages():
    return {f"{slug}.html": page(*entry) for slug, entry in ENTRIES.items()}


def index_page():
    return page(
        "Field notes from the harbor",
        "Choose a field note to read about the tides, weather, or wildlife observed from the harbor.",
        "Use the navigation above to browse the latest observations.",
    )
