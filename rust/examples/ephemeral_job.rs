//! `ZIPBOX_API_KEY=zb_… cargo run --example ephemeral_job`
//!
//! Runs one job in a box the server deletes by itself. The deadline holds even if
//! this process crashes or is killed before it cleans up, and nothing is billed
//! after it.

#[tokio::main(flavor = "current_thread")]
async fn main() -> zipbox::Result<()> {
    let zb = zipbox::Zipbox::from_env()?;
    // Reuse names, never mint one per job: an account holds 250 machine names and a
    // deleted box keeps its name. https://zipbox.ai/docs/machine-limit
    let options = zipbox::CreateOptions {
        name: Some("ephemeral-job".into()),
        // The server deletes it, for good, within a minute of this.
        ttl_seconds: Some(3600),
        ..Default::default()
    };
    let sandbox = zb.sandboxes().create(options).await?;
    if let Some(at) = sandbox.info().and_then(|detail| detail.delete_at.clone()) {
        println!("{} is deleted at {at}", sandbox.id());
    }

    let out = sandbox
        .exec("uname -a && nproc && df -h /root/workspace")
        .await?;
    print!("{}", out.stdout);

    // The job is done: bring the deadline forward. No cleanup call is needed after
    // this; the box is gone two minutes from now whether or not this process is
    // still running.
    let deadline = sandbox
        .set_deadline(zipbox::DeadlineOptions {
            ttl_seconds: Some(120),
            ..Default::default()
        })
        .await?;
    println!("now deleted at {:?}", deadline.delete_at);
    Ok(())
}
