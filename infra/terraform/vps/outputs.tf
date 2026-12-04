output "url" {
  description = "Address of the deployed page."
  value       = local.origin
}

output "demo_password" {
  description = "Password of the demo accounts (demo.user@example.com, demo.admin@example.com). Show with: terraform output -raw demo_password"
  value       = random_password.demo.result
  sensitive   = true
}

output "grafana_url" {
  description = "Grafana of the optional monitoring (monitoring = true and a domain; the A record grafana.<domain> must point at the VPS)."
  value       = local.grafana == "" ? null : "https://${local.grafana}"
}

output "grafana_password" {
  description = "Password of the Grafana user admin. Show with: terraform output -raw grafana_password"
  value       = random_password.grafana.result
  sensitive   = true
}

