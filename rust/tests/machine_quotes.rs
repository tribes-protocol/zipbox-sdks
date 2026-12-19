use serde_json::Value;
use zipbox::{MachineQuote, MachineSize};

#[test]
fn machine_quote_vectors() {
    let vectors: Value =
        serde_json::from_str(include_str!("../../conformance/vectors/machine_quote.json")).unwrap();
    let cases = vectors["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    for v in cases {
        let input = &v["input"];
        let current = &v["context"]["current"];
        let disk = input["diskGb"]
            .as_u64()
            .or_else(|| current["diskGb"].as_u64())
            .unwrap_or(20) as u32;
        let size = if let Some(tier) = input["preset"].as_str() {
            MachineSize::preset(tier, disk).unwrap()
        } else {
            serde_json::from_value(input.clone()).unwrap()
        };
        let q: MachineQuote = serde_json::from_value(v["expected"].clone()).unwrap();
        assert_eq!(q.machine_size, size);
        assert_eq!(serde_json::to_value(&q).unwrap(), v["expected"]);
        let same = !current.is_null()
            && serde_json::from_value::<MachineSize>(current.clone()).unwrap() == size;
        let allowance = current["pricingTerms"] == "allowance";
        assert_eq!(q.is_noop, same);
        assert_eq!(q.ends_allowance, allowance && !same);
        assert_eq!(q.included_vcpus, size.mem_mib / 2048);
        assert_eq!(q.extra_vcpus, size.vcpus.saturating_sub(q.included_vcpus));
        assert_eq!(q.ram_cents, size.mem_mib / 1024 * 250);
        assert_eq!(q.extra_cpu_cents, q.extra_vcpus * 250);
        assert_eq!(
            q.disk_cents,
            if same && allowance {
                0
            } else {
                (disk - 20) * 5
            }
        );
        assert_eq!(
            i64::from(q.monthly_cents),
            i64::from(q.ram_cents + q.extra_cpu_cents + q.disk_cents)
                + q.stored_rate_adjustment_cents
        );
        assert_eq!(
            u64::from(q.hours_per_day),
            input["hoursPerDay"].as_u64().unwrap_or(24)
        );
        assert_eq!(
            q.estimated_monthly_cents,
            (q.monthly_cents * q.hours_per_day + 12) / 24
        );
        let micro = (q.monthly_cents * 10000 + 365) / 730;
        assert_eq!(
            q.usd_per_hour,
            format!("{}.{:06}", micro / 1000000, micro % 1000000)
        );
        if same {
            assert_eq!(current["usdPerHour"], q.usd_per_hour)
        }
    }
}
