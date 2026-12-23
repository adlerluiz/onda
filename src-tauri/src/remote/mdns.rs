use mdns_sd::{ServiceDaemon, ServiceInfo};

pub const MDNS_SERVICE_TYPE: &str = "_musicviz._tcp.local.";

pub struct MdnsAdvertiser {
    daemon: ServiceDaemon,
    fullname: String,
}

impl MdnsAdvertiser {
    pub fn start(port: u16, instance_name: &str) -> Result<Self, String> {
        let daemon =
            ServiceDaemon::new().map_err(|e| format!("Failed to start mDNS daemon: {e}"))?;

        let ip_addr = local_ip_address::local_ip()
            .map(|ip| ip.to_string())
            .unwrap_or_default();

        let host_label = instance_name
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
            .collect::<String>();
        let host_name = if host_label.is_empty() {
            "musicviz.local.".to_string()
        } else {
            format!("{host_label}.local.")
        };

        let service_info = ServiceInfo::new(
            MDNS_SERVICE_TYPE,
            instance_name,
            &host_name,
            ip_addr.as_str(),
            port,
            None,
        )
        .map_err(|e| format!("Failed to build mDNS service info: {e}"))?
        .enable_addr_auto();

        let fullname = service_info.get_fullname().to_string();
        daemon
            .register(service_info)
            .map_err(|e| format!("Failed to register mDNS service: {e}"))?;

        Ok(Self { daemon, fullname })
    }

    pub fn fullname(&self) -> &str {
        &self.fullname
    }

    pub fn shutdown(self) {
        let _ = self.daemon.unregister(&self.fullname);
        let _ = self.daemon.shutdown();
    }
}

impl Drop for MdnsAdvertiser {
    fn drop(&mut self) {
        let _ = self.daemon.unregister(&self.fullname);
    }
}
