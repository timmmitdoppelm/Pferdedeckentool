# Stalllaterne

Deckenempfehlung für die kommende Nacht. Die Seite rechnet lokal im Browser. Pferdeprofile liegen unter den festen Schlüsseln `pd_horses`, `pd_selectedHorseId`, `pd_settings` und `pd_weatherCache` und werden von einem Update nicht gelöscht.

Lokal starten: die Dateien liegen statisch, ein Bundler ist nicht nötig. Im Projektordner `python3 -m http.server 4173` und die Seite im Browser öffnen. Wetter kommt von Open-Meteo (ICON, dazu GFS und ECMWF nur für die Modellabweichung), die Ortssuche von Photon, Nominatim und dem Open-Meteo-Geocoder.

Tests: `node tests/engine.test.mjs` prüft die Rechnung ohne Browser. `node tests/ui.mjs` braucht Playwright und prüft Desktop und Handyansicht.
