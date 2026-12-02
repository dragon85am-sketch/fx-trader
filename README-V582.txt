V5.8.2 — lokalny patch, baza: dostarczony kolektor V5.7.5 z 30 listopada.
Zrob kopie scripts/master-market-collector.ts przed nadpisaniem. Rozpakuj do C:\fx-trader zachowujac katalogi. Jesli aktualny kolektor rozni sie od dostarczonego, nie nadpisuj bez porownania.
Testy PowerShell:
 npx tsx scripts/test-sql-gap-verifier.ts
 npx tsx scripts/test-sql-audit-cache.ts
 npx tsc --noEmit
Domyslnie audyt wylaczony. Do lokalnego testu uzyj osobnego konta PostgreSQL tylko do odczytu:
 $env:SQL_GAP_DATABASE_URL = Read-Host "Adres PostgreSQL read-only"
 $env:SQL_GAP_HEALTH_ENABLED = 'true'
Nie uruchamiaj drugiego kolektora przeciw produkcyjnemu feedowi/bazie. Test integracyjny wykonaj na izolowanym srodowisku. Sam audyt wykonuje SELECT w transakcji READ ONLY; reszta kolektora nadal zapisuje dane.
Pierwszy audyt 60 s po starcie, kolejne 15 min po zakonczeniu poprzedniego. Health Quick czyta cache. Ostatni poprawny wynik pozostaje po bledzie, status SQL_UNAVAILABLE. Brak kalendarza dostawcy; sesje orientacyjne. Nie zmieniono produkcji.
Testy jednostkowe przeszly w kontenerze. Pelny build i test z pg/Prisma wymagaja zaleznosci projektu; nie wykonano ich tutaj.
