//! mDNS / DNS-SD: advertise `_teknicos._tcp.local.` and browse for other TEKNIC OS computers.
//! Pure Rust (`mdns-sd`): no Bonjour service or daemon to install on Windows.

use std::sync::Arc;

use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};

use super::transport::err;
use super::{Discovered, Engine};
use crate::error::HostResult;

pub const SERVICE_TYPE: &str = "_teknicos._tcp.local.";

pub struct Discovery {
    daemon: ServiceDaemon,
}

impl Discovery {
    pub fn start(engine: Arc<Engine>) -> HostResult<Self> {
        let daemon = ServiceDaemon::new().map_err(|e| err(e.to_string()))?;
        let id = engine.identity.device_id.clone();
        let host = format!("teknic-{}.local.", &id[..12.min(id.len())]);
        let properties = [("id", id.as_str()), ("name", engine.identity.name.as_str())];
        let info = ServiceInfo::new(SERVICE_TYPE, &id, &host, "", engine.port(), &properties[..])
            .map_err(|e| err(e.to_string()))?
            .enable_addr_auto();
        daemon.register(info).map_err(|e| err(e.to_string()))?;
        let events = daemon
            .browse(SERVICE_TYPE)
            .map_err(|e| err(e.to_string()))?;
        std::thread::Builder::new()
            .name("sync-discovery".into())
            .spawn(move || {
                while let Ok(event) = events.recv() {
                    match event {
                        ServiceEvent::ServiceResolved(service) => {
                            let Some(device_id) = service.get_property_val_str("id") else {
                                continue;
                            };
                            let name = service.get_property_val_str("name").unwrap_or("?");
                            let Some(ip) = service.get_addresses_v4().into_iter().next() else {
                                continue;
                            };
                            engine.note_discovered(Discovered {
                                device_id: device_id.to_string(),
                                name: name.to_string(),
                                address: format!("{ip}:{}", service.get_port()),
                            });
                        }
                        ServiceEvent::ServiceRemoved(_, fullname) => {
                            if let Some(id) = fullname.split('.').next() {
                                engine.forget_discovered(id);
                            }
                        }
                        _ => {}
                    }
                }
            })
            .map_err(|e| err(e.to_string()))?;
        Ok(Self { daemon })
    }

    pub fn stop(self) {
        let _ = self.daemon.shutdown();
    }
}
