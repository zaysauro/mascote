"""Minimal 5-field cron (minute hour day-of-month month day-of-week), evaluated in an IANA timezone.

Supports `*`, `a`, `a-b`, `*/n`, `a-b/n` and comma lists. Day-of-week 0-7 (0 and 7 = Sunday).
Classic semantics: when both day-of-month and day-of-week are restricted, either may match.
DST: wall-clock times that do not exist (spring-forward gap) are skipped; ambiguous times
(fall-back) fire once, at the first occurrence.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

_RANGES = [(0, 59), (0, 23), (1, 31), (1, 12), (0, 7)]
_NAMES = ["minuto", "hora", "dia do mês", "mês", "dia da semana"]


class CronError(ValueError):
    pass


def _field(expr: str, lo: int, hi: int, name: str) -> frozenset[int]:
    out: set[int] = set()
    for part in expr.split(","):
        step = 1
        if "/" in part:
            part, s = part.split("/", 1)
            if not s.isdigit() or int(s) < 1:
                raise CronError(f"passo inválido em {name}")
            step = int(s)
        if part == "*":
            a, b = lo, hi
        elif "-" in part:
            x, y = part.split("-", 1)
            if not (x.isdigit() and y.isdigit()):
                raise CronError(f"intervalo inválido em {name}")
            a, b = int(x), int(y)
        elif part.isdigit():
            a = b = int(part)
            if step != 1:
                b = hi
        else:
            raise CronError(f"valor inválido em {name}: {part!r}")
        if not (lo <= a <= hi and lo <= b <= hi and a <= b):
            raise CronError(f"{name} fora do intervalo {lo}-{hi}")
        out.update(range(a, b + 1, step))
    return frozenset(out)


@dataclass(frozen=True)
class Cron:
    minutes: frozenset[int]
    hours: frozenset[int]
    dom: frozenset[int]
    months: frozenset[int]
    dow: frozenset[int]
    dom_any: bool
    dow_any: bool
    tz: ZoneInfo

    def _day_ok(self, d: datetime) -> bool:
        dom_ok = d.day in self.dom
        dow_ok = (d.isoweekday() % 7) in self.dow
        if self.dom_any and self.dow_any:
            return True
        if self.dom_any:
            return dow_ok
        if self.dow_any:
            return dom_ok
        return dom_ok or dow_ok

    def next_after(self, after: datetime) -> datetime:
        """First fire time strictly after `after` (aware datetime), returned in UTC."""
        local = after.astimezone(self.tz).replace(second=0, microsecond=0, tzinfo=None) + timedelta(minutes=1)
        limit = local + timedelta(days=366 * 5)
        while local < limit:
            if local.month not in self.months:
                y, m = (local.year + 1, 1) if local.month == 12 else (local.year, local.month + 1)
                local = datetime(y, m, 1)
                continue
            if not self._day_ok(local):
                local = datetime(local.year, local.month, local.day) + timedelta(days=1)
                continue
            if local.hour not in self.hours:
                local = datetime(local.year, local.month, local.day, local.hour) + timedelta(hours=1)
                continue
            if local.minute not in self.minutes:
                local += timedelta(minutes=1)
                continue
            aware = local.replace(tzinfo=self.tz, fold=0)
            # Skip wall-clock times that don't exist (DST gap): they don't survive a UTC round trip.
            if aware.astimezone(UTC).astimezone(self.tz).replace(tzinfo=None) == local:
                return aware.astimezone(UTC)
            local += timedelta(minutes=1)
        raise CronError("a expressão nunca dispara")


def parse(expr: str, tz: str) -> Cron:
    parts = (expr or "").split()
    if len(parts) != 5:
        raise CronError("use 5 campos: minuto hora dia-do-mês mês dia-da-semana")
    try:
        zone = ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError):
        raise CronError(f"fuso horário desconhecido: {tz}") from None
    fields = [_field(p, lo, hi, n) for p, (lo, hi), n in zip(parts, _RANGES, _NAMES, strict=True)]
    dow = frozenset(d % 7 for d in fields[4])
    return Cron(fields[0], fields[1], fields[2], fields[3], dow, parts[2] == "*", parts[4] == "*", zone)


def validate(expr: str, tz: str, min_spacing_minutes: int = 5) -> Cron:
    """Parses and enforces a minimum spacing between consecutive fires (cost/abuse control)."""
    c = parse(expr, tz)
    t = c.next_after(datetime.now(UTC))
    for _ in range(50):
        n = c.next_after(t)
        if n - t < timedelta(minutes=min_spacing_minutes):
            raise CronError(f"frequência máxima: a cada {min_spacing_minutes} minutos")
        t = n
    return c
