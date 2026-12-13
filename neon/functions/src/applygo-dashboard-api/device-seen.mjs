export async function touchDashboardDevice(sql,credentialHash){
  const rows=await sql`
    update career.dashboard_device
    set last_seen_at=now()
    where credential_hash=${credentialHash}
      and active
      and (last_seen_at is null or last_seen_at < now() - interval '5 minutes')
    returning id::text
  `;
  return rows.length===1;
}
