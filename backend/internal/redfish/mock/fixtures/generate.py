import json, sys, os
out = sys.argv[1]
def ref(p): return {"@odata.id": p}
def coll(p, members, name):
    return {"@odata.id": p, "Name": name, "Members": [ref(m) for m in members], "Members@odata.count": len(members)}

def system(base, sid, serial, sku, model, manuf, uuid, logs=True, storage="Storage", reset=True, chassis_id=None):
    s = f"{base}/Systems/{sid}"
    r = {}
    d = {"@odata.id": s, "@odata.type": "#ComputerSystem.v1_5_0.ComputerSystem", "Id": sid, "Name": "System",
         "Manufacturer": manuf, "Model": model, "SerialNumber": serial, "UUID": uuid, "PowerState": "On",
         "Status": {"State": "Enabled", "Health": "OK"},
         "ProcessorSummary": {"Count": 2, "Model": "Synthetic CPU"}, "MemorySummary": {"TotalSystemMemoryGiB": 64},
         "Processors": ref(s+"/Processors"), "Memory": ref(s+"/Memory"),
         storage: ref(s+"/"+storage), "EthernetInterfaces": ref(s+"/EthernetInterfaces")}
    if sku: d["SKU"] = sku
    d["Links"] = {"Chassis": [ref(f"{base}/Chassis/{chassis_id or sid}")]}
    if logs: d["LogServices"] = ref(s+"/LogServices")
    if reset:
        d["Actions"] = {"#ComputerSystem.Reset": {"target": s+"/Actions/ComputerSystem.Reset",
            "ResetType@Redfish.AllowableValues": ["On", "ForceOff", "GracefulShutdown", "GracefulRestart", "ForceRestart"]}}
    r[s] = d
    r[s+"/Processors"] = coll(s+"/Processors", [s+"/Processors/CPU1", s+"/Processors/CPU2"], "Processors")
    for c in ("CPU1","CPU2"):
        r[s+"/Processors/"+c] = {"@odata.id": s+"/Processors/"+c, "Id": c, "Socket": c, "Model": "Synthetic CPU", "TotalCores": 16, "Status": {"State": "Enabled", "Health": "OK"}}
    dimms = ["DIMM_A1", "DIMM_A2"]
    r[s+"/Memory"] = coll(s+"/Memory", [s+"/Memory/"+m for m in dimms], "Memory")
    for i, m in enumerate(dimms):
        r[s+"/Memory/"+m] = {"@odata.id": s+"/Memory/"+m, "Id": m, "DeviceLocator": m, "CapacityMiB": 32768, "PartNumber": "SYNTH-PN-32G",
                             "SerialNumber": "SYNTH-DIMM-%s-%d" % (sid[-1], i + 1), "Status": {"State": "Enabled", "Health": "OK"}}
    if storage == "Storage":
        st = s+"/Storage/RAID.Integrated.1"
        r[s+"/Storage"] = coll(s+"/Storage", [st], "Storage")
        drives = [st+"/Drives/Disk.Bay.0", st+"/Drives/Disk.Bay.1"]
        r[st] = {"@odata.id": st, "Id": "RAID.Integrated.1", "Name": "RAID controller", "Status": {"State": "Enabled", "Health": "OK"},
                 "Drives": [ref(d) for d in drives], "Volumes": ref(st+"/Volumes")}
        for i, d in enumerate(drives):
            r[d] = {"@odata.id": d, "Id": d.rsplit("/", 1)[1], "Name": "Disk %d" % i, "MediaType": "SSD", "CapacityBytes": 480000000000,
                    "SerialNumber": "SYNTH-DISK-%s-%d" % (sid[-1], i), "Status": {"State": "Enabled", "Health": "OK"}}
        r[st+"/Volumes"] = coll(st+"/Volumes", [st+"/Volumes/Disk.Virtual.0"], "Volumes")
        r[st+"/Volumes/Disk.Virtual.0"] = {"@odata.id": st+"/Volumes/Disk.Virtual.0", "Id": "Disk.Virtual.0", "Name": "Virtual Disk 0",
                                          "RAIDType": "RAID1", "CapacityBytes": 480000000000, "Status": {"State": "Enabled", "Health": "OK"}}
    else:
        ss = s+"/SimpleStorage/1"
        r[s+"/SimpleStorage"] = coll(s+"/SimpleStorage", [ss], "Simple Storage")
        r[ss] = {"@odata.id": ss, "Id": "1", "Name": "SATA controller", "Status": {"State": "Enabled", "Health": "OK"},
                 "Devices": [{"Name": "Disk 0", "CapacityBytes": 480000000000, "Status": {"State": "Enabled", "Health": "OK"}},
                             {"Name": "Disk 1", "CapacityBytes": 480000000000, "Status": {"State": "Enabled", "Health": "OK"}}]}
    r[s+"/EthernetInterfaces"] = coll(s+"/EthernetInterfaces", [], "Ethernet Interfaces")
    if logs:
        e = s+"/LogServices/SEL/Entries"
        r[s+"/LogServices"] = coll(s+"/LogServices", [s+"/LogServices/SEL"], "Log Services")
        r[s+"/LogServices/SEL"] = {"@odata.id": s+"/LogServices/SEL", "Id": "SEL", "Entries": ref(e)}
        entries = [("1", "2026-12-01T01:00:00+00:00", "OK", "SYS1001", "System boot completed."),
                   ("2", "2026-12-01T02:00:00+00:00", "Warning", "PSU0003", "Power supply 2 input lost."),
                   ("3", "2026-12-01T03:00:00+00:00", "Critical", "MEM0001", "Multi-bit memory error detected on DIMM_A2.")]
        r[e] = {"@odata.id": e, "Name": "Entries", "Members@odata.count": len(entries),
                "Members": [{"@odata.id": e+"/"+i, "Id": i, "Created": c, "Severity": sev, "MessageId": mid, "Message": msg, "EntryType": "SEL"}
                            for i, c, sev, mid, msg in entries]}
    return r

def dell_supplies(base, c):
    """iDRAC9 shape: each supply links to an OEM current sensor (tenths of an ampere)."""
    r, psus = {}, []
    for i, tenths in enumerate((5, 4)):
        sensor = f"{base}/Systems/System.Embedded.1/Oem/Dell/DellPSNumericSensors/iDRAC.Embedded.1_0x23_PS{i+1}Current{i+1}"
        psus.append({"@odata.id": c+"/Power#/PowerSupplies/%d" % i, "MemberId": str(i), "Name": "PS%d Status" % (i + 1), "SerialNumber": "SYNTH-PSU-%d" % i,
                     "LineInputVoltage": 230, "Status": {"State": "Enabled", "Health": "OK"},
                     "Oem": {"Dell": {"DellPowerSupply": {"Links": {"DellPSNumericSensorCollection": [ref(sensor)]}}}}})
        r[sensor] = {"@odata.id": sensor, "ElementName": "PS%d Current %d" % (i + 1, i + 1), "CurrentReading": tenths, "UnitModifier": -1, "ReadingUnits": "Amps", "EnabledState": "Enabled"}
    r[c+"/Power"] = {"@odata.id": c+"/Power", "PowerControl": [{"PowerConsumedWatts": 212}], "PowerSupplies": psus}
    return r

def chassis(base, cid, legacy, amps=None):
    c = f"{base}/Chassis/{cid}"
    d = {"@odata.id": c, "Id": cid, "Name": "Chassis", "ChassisType": "RackMount", "Status": {"State": "Enabled", "Health": "OK"}}
    r = {}
    if legacy:
        d["Power"] = ref(c+"/Power"); d["Thermal"] = ref(c+"/Thermal")
        r[c+"/Power"] = {"@odata.id": c+"/Power",
                         "PowerSupplies": [{"@odata.id": c+"/Power#/PowerSupplies/%d" % i, "MemberId": str(i), "Name": "PSU %d" % (i + 1),
                                            "SerialNumber": "SYNTH-PSU-%d" % i, "PowerCapacityWatts": 750, "LineInputVoltage": 230,
                                            "PowerInputWatts": 900,  # a rating on real iDRAC8, not a measurement (ADR-0011)
                                            "Status": {"State": "Enabled", "Health": "OK"}} for i in range(2)],
                         "PowerControl": [{"@odata.id": c+"/Power#/PowerControl/0", "PowerConsumedWatts": 212}]}
        r[c+"/Thermal"] = {"@odata.id": c+"/Thermal",
                           "Temperatures": [{"@odata.id": c+"/Thermal#/Temperatures/0", "MemberId": "0", "Name": "System Board Inlet Temp", "PhysicalContext": "Intake", "ReadingCelsius": 23},
                                            {"@odata.id": c+"/Thermal#/Temperatures/1", "MemberId": "1", "Name": "CPU1 Temp", "PhysicalContext": "CPU", "ReadingCelsius": 48}],
                           "Fans": [{"@odata.id": c+"/Thermal#/Fans/%d" % i, "MemberId": str(i), "Name": "Fan %d" % (i + 1), "Reading": 4200 + 120 * i,
                                     "ReadingUnits": "RPM", "Status": {"State": "Enabled", "Health": "OK"}} for i in range(2)]}
    else:
        d["PowerSubsystem"] = ref(c+"/PowerSubsystem"); d["ThermalSubsystem"] = ref(c+"/ThermalSubsystem")
        d["EnvironmentMetrics"] = ref(c+"/EnvironmentMetrics")
        r[c+"/EnvironmentMetrics"] = {"@odata.id": c+"/EnvironmentMetrics", "PowerWatts": {"DataSourceUri": c+"/Sensors/PowerConsumption", "Reading": 212}}
        psus = [c+"/PowerSubsystem/PowerSupplies/%d" % i for i in range(2)]
        r[c+"/PowerSubsystem"] = {"@odata.id": c+"/PowerSubsystem", "PowerSupplies": ref(c+"/PowerSubsystem/PowerSupplies")}
        r[c+"/PowerSubsystem/PowerSupplies"] = coll(c+"/PowerSubsystem/PowerSupplies", psus, "Power Supplies")
        for i, u in enumerate(psus):
            r[u] = {"@odata.id": u, "Id": str(i), "Name": "PSU %d" % (i + 1), "SerialNumber": "SYNTH-PSU-%d" % i, "PowerCapacityWatts": 750,
                    "Status": {"State": "Enabled", "Health": "OK"}}
            if amps == "standard":
                r[u]["Metrics"] = ref(u+"/Metrics")
                r[u+"/Metrics"] = {"@odata.id": u+"/Metrics", "InputCurrentAmps": {"Reading": 0.46}, "InputVoltage": {"Reading": 230}}
        if amps == "dell":
            d["Power"] = ref(c+"/Power")
            r.update(dell_supplies(base, c))
        fans = [c+"/ThermalSubsystem/Fans/%d" % i for i in range(2)]
        r[c+"/ThermalSubsystem"] = {"@odata.id": c+"/ThermalSubsystem", "Fans": ref(c+"/ThermalSubsystem/Fans"), "ThermalMetrics": ref(c+"/ThermalSubsystem/ThermalMetrics")}
        r[c+"/ThermalSubsystem/Fans"] = coll(c+"/ThermalSubsystem/Fans", fans, "Fans")
        for i, u in enumerate(fans):
            r[u] = {"@odata.id": u, "Id": str(i), "Name": "Fan %d" % (i + 1), "SpeedPercent": {"Reading": 40 + i, "SpeedRPM": 4200 + 120 * i},
                    "Status": {"State": "Enabled", "Health": "OK"}}
        r[c+"/ThermalSubsystem/ThermalMetrics"] = {"@odata.id": c+"/ThermalSubsystem/ThermalMetrics", "TemperatureReadingsCelsius": [
            {"DataSourceUri": c+"/Sensors/InletTemp", "DeviceName": "System Board Inlet Temp", "PhysicalContext": "Intake", "Reading": 23},
            {"DataSourceUri": c+"/Sensors/CPU1Temp", "DeviceName": "CPU1 Temp", "PhysicalContext": "CPU", "Reading": 48}]}
    r[c] = d
    return r

def manager(base, mid, fw):
    m = f"{base}/Managers/{mid}"
    return {m: {"@odata.id": m, "Id": mid, "Name": "Manager", "ManagerType": "BMC", "FirmwareVersion": fw, "Status": {"State": "Enabled", "Health": "OK"}}}

def tree(name, root_extra, systems, chassis_ids, legacy, mgr_id, fw, sys_res, update=True, amps=None):
    b = "/redfish/v1"
    r = {}
    root = {"@odata.id": b, "@odata.type": "#ServiceRoot.v1_5_0.ServiceRoot", "Id": "RootService", "Name": "Root Service", "RedfishVersion": "1.6.0",
            "Systems": ref(b+"/Systems"), "Chassis": ref(b+"/Chassis"), "Managers": ref(b+"/Managers"),
            "SessionService": ref(b+"/SessionService"), "Links": {"Sessions": ref(b+"/SessionService/Sessions")}}
    if update: root["UpdateService"] = ref(b+"/UpdateService")
    root.update(root_extra)
    r[b] = root
    r[b+"/SessionService"] = {"@odata.id": b+"/SessionService", "ServiceEnabled": True, "SessionTimeout": 1800, "Sessions": ref(b+"/SessionService/Sessions")}
    r[b+"/Systems"] = coll(b+"/Systems", [f"{b}/Systems/{s}" for s in systems], "Systems")
    r[b+"/Chassis"] = coll(b+"/Chassis", [f"{b}/Chassis/{c}" for c in chassis_ids], "Chassis")
    r[b+"/Managers"] = coll(b+"/Managers", [f"{b}/Managers/{mgr_id}"], "Managers")
    for c in chassis_ids: r.update(chassis(b, c, legacy, amps))
    r.update(manager(b, mgr_id, fw))
    r.update(sys_res)
    if update:
        r[b+"/UpdateService"] = {"@odata.id": b+"/UpdateService", "FirmwareInventory": ref(b+"/UpdateService/FirmwareInventory")}
        r[b+"/UpdateService/FirmwareInventory"] = coll(b+"/UpdateService/FirmwareInventory", [], "Firmware Inventory")
    doc = {"_fixture": "synthetic: no real serials, tags, addresses or credentials", "name": name, "resources": r}
    with open(os.path.join(out, name+".json"), "w") as f: json.dump(doc, f, indent=1, sort_keys=True); f.write("\n")

b = "/redfish/v1"
tree("generic", {"Vendor": "Synthetic"}, ["1"], ["1"], False, "1", "1.00.00",
     system(b, "1", "SYNTH-0001", None, "Generic Server", "Synthetic", "00000000-0000-4000-8000-000000000001", logs=False), amps="standard")
tree("dell-idrac8", {"Oem": {"Dell": {"@odata.type": "#DellServiceRoot.v1_0_0.ServiceRootSummary", "ServiceTag": "SYNTH8A"}}},
     ["System.Embedded.1"], ["System.Embedded.1"], True, "iDRAC.Embedded.1", "2.70.70.70",
     system(b, "System.Embedded.1", "SYNTH-0008", "SYNTH8A", "PowerEdge R630", "Dell Inc.", "00000000-0000-4000-8000-000000000008", storage="SimpleStorage"), update=True)
tree("dell-idrac9", {"Vendor": "Dell", "Oem": {"Dell": {"@odata.type": "#DellServiceRoot.v1_0_0.DellServiceRoot", "ServiceTag": "SYNTH9A"}}},
     ["System.Embedded.1"], ["System.Embedded.1"], False, "iDRAC.Embedded.1", "7.00.00.00",
     system(b, "System.Embedded.1", "SYNTH-0009", "SYNTH9A", "PowerEdge R750", "Dell Inc.", "00000000-0000-4000-8000-000000000009"), amps="dell")
ms = {}
ms.update(system(b, "sys-a", "SYNTH-000A", None, "Blade A", "Synthetic", "00000000-0000-4000-8000-00000000000a", chassis_id="enclosure"))
ms.update(system(b, "sys-b", "SYNTH-000B", None, "Blade B", "Synthetic", "00000000-0000-4000-8000-00000000000b", chassis_id="enclosure"))
tree("multi-system", {"Vendor": "Synthetic"}, ["sys-a", "sys-b"], ["enclosure"], False, "1", "3.1.0", ms)
