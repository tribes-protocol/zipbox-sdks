//! Create or reuse a billable box. Run interactively with ZIPBOX_API_KEY set.
use std::io::{self, IsTerminal};
use zipbox::{CreateOptions, MachineSize, ResizeConfirmation, ResizeTarget, Zipbox};

fn approve(question: &str) -> io::Result<bool> {
    println!("{question} [yes/no]");
    let mut answer = String::new();
    io::stdin().read_line(&mut answer)?;
    Ok(answer.trim() == "yes")
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let zb = Zipbox::from_env()?;
    let options = CreateOptions {
        machine_size: Some(MachineSize::new(3, 4, 80)),
        ..Default::default()
    };
    let sandbox = zb
        .sandboxes()
        .get_or_create_with("resize-demo", options)
        .await?;
    let p = sandbox
        .preview_resize(ResizeTarget::Tier("m".into()))
        .await?;
    println!("{p:#?}");
    if p.target.is_noop || !io::stdin().is_terminal() {
        return Ok(());
    }
    let question = if p.starts {
        "Resize and start this box at this rate? It is not running now and bills once it starts."
    } else {
        "Resize and restart at this rate? Files stay, running programs stop."
    };
    if !approve(question)? {
        return Ok(());
    }
    if p.target.ends_allowance && !approve("Permanently give up free disk on this box?")? {
        return Ok(());
    }

    // Save this exact confirmation before sending if you need to retry.
    let confirmation = ResizeConfirmation {
        machine_size: p.target.machine_size,
        expected_revision: p.pricing_revision,
        price_version: p.price_version,
        expected_monthly_cents: p.target.monthly_cents,
        request_id: uuid::Uuid::new_v4().to_string(),
        confirm_restart: p.restarts,
        acknowledge_allowance: p.target.ends_allowance,
    };
    println!("{:?}", sandbox.resize(&confirmation).await?);
    Ok(())
}
