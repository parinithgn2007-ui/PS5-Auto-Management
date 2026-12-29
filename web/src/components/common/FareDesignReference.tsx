export function FareDesignReference({ title = 'Approved Shivamogga fare baseline' }: { title?: string }) {
  return (
    <section className='fare-reference' aria-labelledby='fare-reference-title'>
      <div className='fare-reference-heading'>
        <div>
          <p className='desk-eyebrow'>Approved fare design reference</p>
          <h2 id='fare-reference-title'>{title}</h2>
        </div>
        <span className='desk-status'>Backend-calculated at ride start</span>
      </div>
      <div className='fare-rule-grid'>
        <div><span>Base fare</span><strong>₹40.00</strong><small>First 1.5 km</small></div>
        <div><span>Thereafter</span><strong>Proportional</strong><small>Same per-kilometre rate</small></div>
        <div><span>Night surcharge</span><strong>30%</strong><small>Entire fare for night-start rides</small></div>
        <div><span>Route limit</span><strong>10 km</strong><small>Longer actual road routes rejected</small></div>
      </div>
      <p className='fare-time-rule'>
        Night window: 10:00 PM inclusive to 6:00 AM exclusive (Asia/Kolkata). Daytime starts keep daytime fare even if crossing 10:00 PM. Examples: 10 km daytime ₹266.67 · nighttime ₹346.67. Authoritative fare comes only from the active database `fare_rules` version at server-recorded ride start.
      </p>
    </section>
  )
}
