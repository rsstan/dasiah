terraform {
  required_version = ">= 1.6"

  required_providers {
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9"
    }
    tls = {
      source  = "hashicorp/tls"
      version = "~> 4.4"
    }
    hcloud = {
      source  = "hetznercloud/hcloud"
      version = "~> 1.70.2"
    }
  }
}
