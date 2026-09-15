terraform {
  required_version = ">= 1.6.0"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "5.22.0"
    }
    /*
      random = {
        source  = "hashicorp/random"
        version = "3.7.2"
      }
    */
    time = {
      source  = "hashicorp/time"
      version = "~> 0.13"
    }
    google = {
      source  = "hashicorp/google"
      version = "~> 7.0"
    }
  }
}
