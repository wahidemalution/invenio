import json, sys, os
out = sys.argv[1]
def ref(p): return {"@odata.id": p}
def coll(p, members, name):
    return {"@odata.id": p, "Name": name, "Members": [ref(m) for m in members], "Members@odata.count": len(members)}

def system(base, sid, serial, sku, model, manuf, uuid, logs=True, storage="Storage", reset=True):
    s = f"{base}/Systems/{sid}"
    r = {}
    d = {"@odata.id": s, "@odata.type": "#ComputerSystem.v1_5_0.ComputerSystem", "Id": sid, "Name": "System",
         "Manufacturer": manuf, "Model": model, "SerialNumber": serial, "UUID": uuid, "PowerState": "On",
         "Status": {"State": "Enabled", "Health": "OK"},
         "ProcessorSummary": {"Count": 2, "Model": "Synthetic CPU"}, "MemorySummary": {"TotalSystemMemoryGiB": 64},
         "Processors": ref(s+"/Processors"), "Memory": ref(s+"/Memory"),
         storage: ref(s+"/"+storage), "EthernetInterfaces": ref(s+"/EthernetInterfaces")}
    if sku: d["SKU"] = sku
    if logs: d["LogServices"] = ref(s+"/LogServices")
    if reset:
        d["Actions"] = {"#ComputerSystem.Reset": {"target": s+"/Actions/ComputerSystem.Reset",
            "ResetType@Redfish.AllowableValues": ["On", "ForceOff", "GracefulShutdown", "GracefulRestart", "ForceRestart"]}}
    r[s] = d
    r[s+"/Processors"] = coll(s+"/Processors", [s+"/Processors/CPU1", s+"/Processors/CPU2"], "Processors")
    for c in ("CPU1","CPU2"):
        r[s+"/Processors/"+c] = {"@odata.id": s+"/Processors/"+c, "Id": c, "Socket": c, "Model": "Synthetic CPU", "TotalCores": 16, "Status": {"State": "Enabled", "Health": "OK"}}
    r[s+"/Memory"] = coll(s+"/Memory", [s+"/Memory/DIMM_A1"], "Memory")
    r[s+"/Memory/DIMM_A1"] = {"@odata.id": s+"/Memory/DIMM_A1", "Id": "DIMM_A1", "DeviceLocator": "DIMM_A1", "CapacityMiB": 32768, "SerialNumber": "SYNTH-DIMM-0001", "Status": {"State": "Enabled", "Health": "OK"}}
    r[s+"/"+storage] = coll(s+"/"+storage, [], storage)
    r[s+"/EthernetInterfaces"] = coll(s+"/EthernetInterfaces", [], "Ethernet Interfaces")
    if logs:
        r[s+"/LogServices"] = coll(s+"/LogServices", [s+"/LogServices/SEL"], "Log Services")
        r[s+"/LogServices/SEL"] = {"@odata.id": s+"/LogServices/SEL", "Id": "SEL", "Entries": ref(s+"/LogServices/SEL/Entries")}
        r[s+"/LogServices/SEL/Entries"] = coll(s+"/LogServices/SEL/Entries", [], "Entries")
    return r

def chassis(base, cid, legacy):
    c = f"{base}/Chassis/{cid}"
    d = {"@odata.id": c, "Id": cid, "Name": "Chassis", "ChassisType": "RackMount", "Status": {"State": "Enabled", "Health": "OK"}}
    r = {}
    if legacy:
        d["Power"] = ref(c+"/Power"); d["Thermal"] = ref(c+"/Thermal")
        r[c+"/Power"] = {"@odata.id": c+"/Power", "PowerSupplies": [{"@odata.id": c+"/Power#/PowerSupplies/0", "MemberId": "0", "Name": "PSU 1", "Status": {"State": "Enabled", "Health": "OK"}}],
                         "PowerControl": [{"@odata.id": c+"/Power#/PowerControl/0", "PowerConsumedWatts": 212}]}
        r[c+"/Thermal"] = {"@odata.id": c+"/Thermal", "Temperatures": [{"@odata.id": c+"/Thermal#/Temperatures/0", "Name": "Inlet", "ReadingCelsius": 23}],
                           "Fans": [{"@odata.id": c+"/Thermal#/Fans/0", "Name": "Fan 1", "Reading": 4200}]}
    else:
        d["PowerSubsystem"] = ref(c+"/PowerSubsystem"); d["ThermalSubsystem"] = ref(c+"/ThermalSubsystem")
        r[c+"/PowerSubsystem"] = {"@odata.id": c+"/PowerSubsystem", "PowerSupplies": ref(c+"/PowerSubsystem/PowerSupplies")}
        r[c+"/PowerSubsystem/PowerSupplies"] = coll(c+"/PowerSubsystem/PowerSupplies", [], "Power Supplies")
        r[c+"/ThermalSubsystem"] = {"@odata.id": c+"/ThermalSubsystem", "Fans": ref(c+"/ThermalSubsystem/Fans")}
        r[c+"/ThermalSubsystem/Fans"] = coll(c+"/ThermalSubsystem/Fans", [], "Fans")
    r[c] = d
    return r

def manager(base, mid, fw):
    m = f"{base}/Managers/{mid}"
    return {m: {"@odata.id": m, "Id": mid, "Name": "Manager", "ManagerType": "BMC", "FirmwareVersion": fw, "Status": {"State": "Enabled", "Health": "OK"}}}

def tree(name, root_extra, systems, chassis_ids, legacy, mgr_id, fw, sys_res, update=True):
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
    for c in chassis_ids: r.update(chassis(b, c, legacy))
    r.update(manager(b, mgr_id, fw))
    r.update(sys_res)
    if update:
        r[b+"/UpdateService"] = {"@odata.id": b+"/UpdateService", "FirmwareInventory": ref(b+"/UpdateService/FirmwareInventory")}
        r[b+"/UpdateService/FirmwareInventory"] = coll(b+"/UpdateService/FirmwareInventory", [], "Firmware Inventory")
    doc = {"_fixture": "synthetic: no real serials, tags, addresses or credentials", "name": name, "resources": r}
    with open(os.path.join(out, name+".json"), "w") as f: json.dump(doc, f, indent=1, sort_keys=True); f.write("\n")

b = "/redfish/v1"
tree("generic", {"Vendor": "Synthetic"}, ["1"], ["1"], False, "1", "1.00.00",
     system(b, "1", "SYNTH-0001", None, "Generic Server", "Synthetic", "00000000-0000-4000-8000-000000000001", logs=False))
tree("dell-idrac8", {"Oem": {"Dell": {"@odata.type": "#DellServiceRoot.v1_0_0.ServiceRootSummary", "ServiceTag": "SYNTH8A"}}},
     ["System.Embedded.1"], ["System.Embedded.1"], True, "iDRAC.Embedded.1", "2.70.70.70",
     system(b, "System.Embedded.1", "SYNTH-0008", "SYNTH8A", "PowerEdge R630", "Dell Inc.", "00000000-0000-4000-8000-000000000008", storage="SimpleStorage"), update=True)
tree("dell-idrac9", {"Vendor": "Dell", "Oem": {"Dell": {"@odata.type": "#DellServiceRoot.v1_0_0.DellServiceRoot", "ServiceTag": "SYNTH9A"}}},
     ["System.Embedded.1"], ["System.Embedded.1"], False, "iDRAC.Embedded.1", "7.00.00.00",
     system(b, "System.Embedded.1", "SYNTH-0009", "SYNTH9A", "PowerEdge R750", "Dell Inc.", "00000000-0000-4000-8000-000000000009"))
ms = {}
ms.update(system(b, "sys-a", "SYNTH-000A", None, "Blade A", "Synthetic", "00000000-0000-4000-8000-00000000000a"))
ms.update(system(b, "sys-b", "SYNTH-000B", None, "Blade B", "Synthetic", "00000000-0000-4000-8000-00000000000b"))
tree("multi-system", {"Vendor": "Synthetic"}, ["sys-a", "sys-b"], ["enclosure"], False, "1", "3.1.0", ms)
