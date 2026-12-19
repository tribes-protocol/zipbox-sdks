"""Server quote vectors through the SDK's wire models and size helpers."""

import json
from pathlib import Path

import pytest

from zipbox import MachineQuote, MachineSize, machine_size, preset_size

CASES = json.loads(
    (Path(__file__).resolve().parents[2] / "conformance/vectors/machine_quote.json").read_text()
)["cases"]


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_quote(case):
    q = MachineQuote.from_json(case["expected"])
    values = case["input"]
    current = case["context"].get("current", {})
    disk = values.get("diskGb", current.get("diskGb", 20))
    if "preset" in values:
        size = preset_size(values["preset"], disk)
    else:
        size = machine_size(values["vcpus"], values["memMib"] // 1024, disk)
    assert size == q.machine_size
    same = bool(current) and MachineSize.from_json(current) == size
    allowance = current.get("pricingTerms") == "allowance"
    assert q.is_noop == same
    assert q.ends_allowance == (allowance and not same)
    assert q.included_vcpus == size.mem_mib // 2048
    assert q.extra_vcpus == max(0, size.vcpus - q.included_vcpus)
    assert q.ram_cents == size.mem_mib // 1024 * 250
    assert q.extra_cpu_cents == q.extra_vcpus * 250
    assert q.disk_cents == (0 if same and allowance else (disk - 20) * 5)
    assert (
        q.monthly_cents
        == q.ram_cents + q.extra_cpu_cents + q.disk_cents + q.stored_rate_adjustment_cents
    )
    assert q.hours_per_day == values.get("hoursPerDay", 24)
    assert q.estimated_monthly_cents == (q.monthly_cents * q.hours_per_day + 12) // 24
    micro = (q.monthly_cents * 10000 + 365) // 730
    assert q.usd_per_hour == f"{micro // 1000000}.{micro % 1000000:06d}"
    if same:
        assert q.usd_per_hour == current["usdPerHour"]


@pytest.mark.parametrize(
    "field,value", [("monthlyCents", True), ("endsAllowance", 1), ("usdPerHour", 0)]
)
def test_invalid_quote(field, value):
    with pytest.raises(ValueError):
        MachineQuote.from_json({**CASES[0]["expected"], field: value})
