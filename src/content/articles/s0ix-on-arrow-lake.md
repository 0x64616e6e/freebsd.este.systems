---
title: 'Teaching FreeBSD to sleep like a modern laptop'
description: 'How suspend-to-idle on FreeBSD went from 0% to 99% S0ix residency on an Arrow Lake ThinkPad: sleep states, the hardware, every blocker and fix, the wake loop, the patches and the tools.'
standfirst: 'This laptop has no S3 sleep. Its firmware offers only suspend-to-idle: the system stays technically on, and the chip itself must find its way into a near-off state called S0ix. When we started, FreeBSD "suspended" but the chip never got there. It burned power with the processor wide awake, and woke up by itself within seconds. This article explains every concept, component and fix that changed that.'
label: 'Deep dive'
kicker: 'FreeBSD 16 · ThinkPad · Core Ultra 7 255U (Arrow Lake-U)'
number: '002'
published: '2026-12-10'
updated: '2026-12-10'
readingTime: '35 min read'
author: 'Daniel Niculescu'
tags: ['FreeBSD', 'Power management', 'S0ix', 'ACPI', 'Arrow Lake']
toc:
  - { id: 'problem', label: 'Before and after' }
  - { id: 'concepts', label: 'Core concepts' }
  - { id: 'hardware', label: 'The hardware' }
  - { id: 'gate', label: 'The S0ix gate' }
  - { id: 'journey', label: 'The investigation' }
  - { id: 'giant', label: 'CPU parking' }
  - { id: 'gpu', label: 'Graphics' }
  - { id: 'ltr', label: 'Latency tolerance' }
  - { id: 'devices', label: 'Device power' }
  - { id: 'wake', label: 'The wake loop' }
  - { id: 'sequence', label: 'Suspend sequence' }
  - { id: 'patches', label: 'The patches' }
  - { id: 'tools', label: 'Measuring it' }
  - { id: 'ops', label: 'Living with it' }
  - { id: 'open', label: 'Still open' }
  - { id: 'glossary', label: 'Glossary' }
---
<!-- ============ HERO ============ -->
<section id="problem">
<div class="readout" role="group" aria-label="Before and after">
<div class="before">
<span class="when">Before (6 December)</span>
<dl>
<dt>SLP_S0 asserted</dt><dd>0% of the suspend</dd>
<dt>Deepest package state</dt><dd>PC0 (fully awake)</dd>
<dt>Package power</dt><dd>≈ 2.5 W</dd>
<dt>Stays asleep</dt><dd>1–60 s, then wakes itself</dd>
</dl>
</div>
<div class="after">
<span class="when">After (10 December)</span>
<dl>
<dt>SLP_S0 asserted</dt><dd>99% of the suspend</dd>
<dt>Deepest package state</dt><dd>PC10 99%</dd>
<dt>Package power</dt><dd>≈ 1.3 W (same as Linux)</dd>
<dt>Stays asleep</dt><dd>until lid, key or button</dd>
</dl>
</div>
</div>
<div class="prose">
<p>Thirteen changes did it: eleven in the FreeBSD kernel and two in the Intel graphics driver (drm-kmod). There was no single bug. S0ix is an <em>everything-must-agree</em> state, and each fix removed one reason the chip had to stay awake. The rest of this guide shows what those reasons were and how they were found.</p>
</div>
</section>
<!-- ============ CONCEPTS ============ -->
<section id="concepts">
<span class="kicker">Part 1</span>
<h2>Core concepts</h2>
<div class="prose">
<p>Power management on a modern PC happens at several layers at once. Each layer has its own vocabulary, and S0ix only happens when every layer is in its deepest state at the same time. Here are the layers, from the whole system down to a single device.</p>
</div>
<figure>
<div class="fig-box">
<svg viewBox="0 0 900 330" role="img" aria-label="Sleep states as a ladder: S0 running at the top, then deeper idle states inside S0 down to S0ix, with S3 shown as unavailable and S4 and S5 as off states">
<defs>
<marker id="ar1" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="head"/></marker>
</defs>
<text x="20" y="26" class="t-head">Inside S0: the system is "on"; the OS and the hardware decide how idle</text>
<rect x="20" y="40" width="150" height="70" rx="8" class="box"/>
<text x="95" y="68" text-anchor="middle" class="t-head">S0 active</text>
<text x="95" y="88" text-anchor="middle" class="t-small">code running</text>
<line x1="170" y1="75" x2="198" y2="75" class="ln" marker-end="url(#ar1)"/>
<rect x="200" y="40" width="160" height="70" rx="8" class="box"/>
<text x="280" y="64" text-anchor="middle" class="t-head">Core C-states</text>
<text x="280" y="82" text-anchor="middle" class="t-small">one core sleeps</text>
<text x="280" y="98" text-anchor="middle" class="t-mono">C1 · C6 · C7</text>
<line x1="360" y1="75" x2="388" y2="75" class="ln" marker-end="url(#ar1)"/>
<rect x="390" y="40" width="190" height="70" rx="8" class="box-sleep"/>
<text x="485" y="64" text-anchor="middle" class="t-head">Package C-states</text>
<text x="485" y="82" text-anchor="middle" class="t-small">all cores + shared parts</text>
<text x="485" y="98" text-anchor="middle" class="t-mono">PC2 · PC6 · PC8 · PC10</text>
<line x1="580" y1="75" x2="608" y2="75" class="ln" marker-end="url(#ar1)"/>
<rect x="610" y="40" width="270" height="70" rx="8" class="box-fixed"/>
<text x="745" y="64" text-anchor="middle" class="t-head">S0ix (S0i2.x)</text>
<text x="745" y="82" text-anchor="middle" class="t-small">whole SoC near-off, RAM in self-refresh</text>
<text x="745" y="98" text-anchor="middle" class="t-mono">SLP_S0# asserted</text>
<text x="20" y="160" class="t-head">Firmware sleep states: the platform powers rails off</text>
<rect x="20" y="175" width="190" height="62" rx="8" class="box-block"/>
<text x="115" y="201" text-anchor="middle" class="t-head">S3 suspend-to-RAM</text>
<text x="115" y="221" text-anchor="middle" class="t-small">not offered by this firmware</text>
<rect x="230" y="175" width="190" height="62" rx="8" class="box"/>
<text x="325" y="201" text-anchor="middle" class="t-head">S4 hibernate</text>
<text x="325" y="221" text-anchor="middle" class="t-small">memory saved to disk</text>
<rect x="440" y="175" width="190" height="62" rx="8" class="box"/>
<text x="535" y="201" text-anchor="middle" class="t-head">S5 soft-off</text>
<text x="535" y="221" text-anchor="middle" class="t-small">power off</text>
<text x="20" y="282" class="t-head">Device states, per PCI or ACPI device</text>
<rect x="20" y="294" width="96" height="28" rx="6" class="box"/><text x="68" y="313" text-anchor="middle" class="t-mono">D0 on</text>
<rect x="126" y="294" width="96" height="28" rx="6" class="box-soft"/><text x="174" y="313" text-anchor="middle" class="t-mono">D1 / D2</text>
<rect x="232" y="294" width="120" height="28" rx="6" class="box-sleep"/><text x="292" y="313" text-anchor="middle" class="t-mono">D3hot</text>
<rect x="362" y="294" width="140" height="28" rx="6" class="box-fixed"/><text x="432" y="313" text-anchor="middle" class="t-mono">D3cold (no power)</text>
<text x="520" y="313" class="t-small">a device in D0 can veto S0ix</text>
</svg>
</div>
<figcaption>Suspend-to-idle lives entirely in the top row. FreeBSD's job is to push every core, the package and every device far enough down that the platform controller can take the final step to S0ix by itself.</figcaption>
</figure>
<div class="concepts">
<div class="concept">
<span class="tag">System sleep</span>
<h3>Suspend-to-idle (s2idle)</h3>
<p>Instead of asking the firmware to cut power (S3), the OS stops everything, puts devices in low-power states and idles the CPUs. The hardware notices that nothing is happening and drops into S0ix. Microsoft calls this <em>Modern Standby</em>; the firmware advertises it with the FADT flag <code>LOW_POWER_S0</code>.</p>
<p class="eg">On this laptop <code>hw.acpi.supported_sleep_state</code> lists only <code>S4 S5</code>: suspend-to-idle is the only way to sleep.</p>
</div>
<div class="concept">
<span class="tag">CPU</span>
<h3>C-states and MWAIT</h3>
<p>An idle core enters a C-state: the deeper the state, the more of the core is turned off and the longer it takes to wake. The OS asks for one with the <code>MWAIT</code> instruction and a <em>hint</em> taken from the ACPI <code>_CST</code> table. <code>MONITOR</code> picks a memory line; a write to it, or an interrupt, wakes the core.</p>
<p class="eg">The deepest hint here is <code>0x60</code> (C10 request). Hardware can still <em>demote</em> a request to a shallower state if interrupts arrive often.</p>
</div>
<div class="concept">
<span class="tag">Package</span>
<h3>Package C-states (PC2–PC10)</h3>
<p>The package (the whole chip) can only go as deep as its least idle part allows. One awake core, one busy GPU tile or one device asking for fast memory access keeps the entire package at PC0 or PC2. PC10 means essentially everything on the compute side is off.</p>
<p class="eg">Residency counters: MSRs <code>0x60D</code> (PC2) … <code>0x632</code> (PC10), counting at TSC rate.</p>
</div>
<div class="concept">
<span class="tag">Platform</span>
<h3>S0ix and the SLP_S0# signal</h3>
<p>Below PC10, the <strong>PMC</strong> (Power Management Controller, a small microcontroller in the SoC tile) checks a long list of conditions. Only when all of them are true does it assert the <code>SLP_S0#</code> pin, turn off PLLs and the main fabric, and put RAM into self-refresh. That is S0ix. The time it was asserted is the one number that proves real deep sleep.</p>
<p class="eg">Counter: <code>PWRMBASE + 0x193C</code>, one tick per 122 µs (8197 Hz, from the ACPI LPIT table).</p>
</div>
<div class="concept">
<span class="tag">Devices</span>
<h3>D-states, _S0W and power resources</h3>
<p>Each device has its own power state, set through the PCI <code>PMCSR</code> register and ACPI methods (<code>_PS0</code>/<code>_PS3</code>). ACPI <em>power resources</em> (<code>_PR0</code>, <code>_PR3</code>) are rails the firmware can switch off when no device needs them; that is D3cold. <code>_S0W</code> says how deep a device may go while the system stays in S0.</p>
<p class="eg"><code>pciconf -w -h pci0:0:11:0 0x84 0x000b</code> writes PMCSR: D3hot (bits 1:0 = 3) plus No-Soft-Reset.</p>
</div>
<div class="concept">
<span class="tag">PCIe</span>
<h3>Latency Tolerance Reporting (LTR)</h3>
<p>Each device tells the PMC how quickly it needs its memory requests served: "I can wait 189 µs". The PMC refuses any state whose wake-up takes longer than the smallest LTR it holds. A device that keeps an active-link LTR while suspended silently blocks S0ix.</p>
<p class="eg">The PMC can be told to ignore chosen LTR sources through the <code>LTR_IGNORE</code> register (<code>PWRMBASE + 0x1B0C</code>).</p>
</div>
<div class="concept">
<span class="tag">ACPI events</span>
<h3>SCI, GPEs, the EC and Notify</h3>
<p>Firmware events reach the OS as one interrupt, the <strong>SCI</strong>. Its causes are <em>GPEs</em> (general-purpose event bits), many of them raised by the <strong>embedded controller</strong> (EC, the laptop's housekeeping chip: battery, lid, keyboard lights). The OS runs the GPE's ACPI method, which may <code>Notify()</code> a device: <code>0x80</code> "status changed", <code>0x02</code> "device wake".</p>
<p class="eg">On this ThinkPad the EC raises a GPE about every 4 s while suspended, mostly battery and thermal updates.</p>
</div>
<div class="concept">
<span class="tag">Graphics</span>
<h3>GTs, RC6, GuC</h3>
<p>The Intel GPU has two <em>GTs</em>: the render GT and, since Meteor Lake, a separate <em>media GT</em> for video. Each has a sleep state, <strong>RC6</strong>, and its own microcontroller, the <strong>GuC</strong>, that schedules work and manages power (SLPC). HuC and GSC are further firmware engines for media and content protection.</p>
<p class="eg">An unmanaged GT never enters RC6 and keeps the package at PC2.</p>
</div>
<div class="concept">
<span class="tag">Kernel</span>
<h3>Giant, rendezvous and adaptive spinning</h3>
<p><strong>Giant</strong> is FreeBSD's oldest kernel lock, still used by the device tree (<code>bus_topo_lock()</code>). A thread that wants a lock held by a <em>running</em> thread spins instead of sleeping, expecting it to be released soon. <code>smp_rendezvous()</code> runs a function on every CPU at the same time.</p>
<p class="eg">Those two facts together explain the first big blocker; see <a href="#giant">CPU parking</a>.</p>
</div>
</div>
</section>
<!-- ============ HARDWARE ============ -->
<section id="hardware">
<span class="kicker">Part 2</span>
<h2>The hardware, and where each blocker lived</h2>
<div class="prose">
<p>The Core Ultra 7 255U is not one die but several <em>tiles</em> in one package. Knowing which tile a component sits on explains why some fixes changed package C-states and others only changed SLP_S0. Compute-side problems keep the <em>package</em> shallow; SoC and I/O problems leave the package at PC10 but stop the PMC from asserting SLP_S0.</p>
</div>
<figure>
<div class="fig-box">
<svg viewBox="0 0 900 470" role="img" aria-label="Arrow Lake-U package map: compute, graphics, SoC and IO tiles, with every component that blocked S0ix marked and its fix named">
<rect x="10" y="10" width="880" height="400" rx="12" class="box-soft"/>
<text x="26" y="34" class="t-head">Core Ultra 7 255U package</text>
<rect x="26" y="48" width="260" height="170" rx="10" class="box"/>
<text x="40" y="70" class="t-head">Compute tile</text>
<rect x="40" y="82" width="70" height="34" rx="5" class="box-soft"/><text x="75" y="104" text-anchor="middle" class="t-mono">2 P-cores</text>
<rect x="118" y="82" width="70" height="34" rx="5" class="box-soft"/><text x="153" y="104" text-anchor="middle" class="t-mono">8 E-cores</text>
<rect x="196" y="82" width="76" height="34" rx="5" class="box-soft"/><text x="234" y="104" text-anchor="middle" class="t-mono">14 thr.</text>
<rect x="40" y="128" width="232" height="76" rx="6" class="box-block"/>
<text x="52" y="148" class="t-head">Blocker: a spinning CPU</text>
<text x="52" y="166" class="t-small">a thread spun on Giant in C0</text>
<text x="52" y="182" class="t-small">for the whole suspend</text>
<text x="52" y="198" class="t-small c-fixed" style="fill:var(--fixed)">fixed: park all CPUs</text>
<rect x="300" y="48" width="270" height="170" rx="10" class="box"/>
<text x="314" y="70" class="t-head">Graphics tile</text>
<rect x="314" y="82" width="116" height="122" rx="6" class="box-block"/>
<text x="324" y="102" class="t-head">Render GT</text>
<text x="324" y="120" class="t-small">RC6 switched off</text>
<text x="324" y="136" class="t-small">on every suspend</text>
<text x="324" y="190" class="t-small" style="fill:var(--fixed)">fixed: drm 0001</text>
<rect x="440" y="82" width="116" height="122" rx="6" class="box-block"/>
<text x="450" y="102" class="t-head">Media GT</text>
<text x="450" y="120" class="t-small">skipped entirely:</text>
<text x="450" y="136" class="t-small">GuC never answered</text>
<text x="450" y="174" class="t-small" style="fill:var(--fixed)">fixed: vmap() +</text>
<text x="450" y="190" class="t-small" style="fill:var(--fixed)">drm 0002</text>
<rect x="584" y="48" width="290" height="350" rx="10" class="box"/>
<text x="598" y="70" class="t-head">SoC tile</text>
<rect x="598" y="82" width="262" height="66" rx="6" class="box-accent"/>
<text x="610" y="102" class="t-head">PMC (PWRMBASE 0xFE000000)</text>
<text x="610" y="120" class="t-small">checks every requirement,</text>
<text x="610" y="136" class="t-small">asserts SLP_S0#, holds the LTRs</text>
<rect x="598" y="156" width="126" height="64" rx="6" class="box-block"/>
<text x="608" y="176" class="t-head">NPU</text>
<text x="608" y="192" class="t-small">no driver, left D0</text>
<text x="608" y="210" class="t-small" style="fill:var(--fixed)">PCI quirk</text>
<rect x="734" y="156" width="126" height="64" rx="6" class="box-block"/>
<text x="744" y="176" class="t-head">GbE MAC</text>
<text x="744" y="192" class="t-small">no S0ix flow, LTR</text>
<text x="744" y="210" class="t-small" style="fill:var(--fixed)">em patches</text>
<rect x="598" y="228" width="126" height="64" rx="6" class="box-block"/>
<text x="608" y="248" class="t-head">south xHCI</text>
<text x="608" y="264" class="t-small">links left in U0</text>
<text x="608" y="282" class="t-small" style="fill:var(--fixed)">xhci patch</text>
<rect x="734" y="228" width="126" height="64" rx="6" class="box-soft"/>
<text x="744" y="248" class="t-head">2 LP E-cores</text>
<text x="744" y="264" class="t-small">audio, LPSS: no</text>
<text x="744" y="282" class="t-small">change needed</text>
<rect x="598" y="300" width="262" height="84" rx="6" class="box-soft"/>
<text x="610" y="320" class="t-head">eSPI → embedded controller</text>
<text x="610" y="338" class="t-small">battery, lid, power button, keyboard</text>
<text x="610" y="354" class="t-small">raises an SCI about every 4 s</text>
<text x="610" y="372" class="t-small" style="fill:var(--fixed)">handled by the wake loop</text>
<rect x="26" y="232" width="544" height="166" rx="10" class="box"/>
<text x="40" y="254" class="t-head">IO tile (IOE) and Type-C subsystem (TCSS)</text>
<rect x="40" y="266" width="160" height="118" rx="6" class="box-block"/>
<text x="52" y="286" class="t-head">TCSS xHCI</text>
<text x="52" y="304" class="t-small">only D3hot (_S3D),</text>
<text x="52" y="320" class="t-small">power rail stayed on</text>
<text x="52" y="372" class="t-small" style="fill:var(--fixed)">fixed: use _S0W</text>
<rect x="210" y="266" width="170" height="118" rx="6" class="box-block"/>
<text x="222" y="286" class="t-head">Thunderbolt DMA ×2</text>
<text x="222" y="304" class="t-small">no driver, left in D0</text>
<text x="222" y="320" class="t-small">package fine, no SLP_S0</text>
<text x="222" y="372" class="t-small" style="fill:var(--fixed)">PCI quirk</text>
<rect x="390" y="266" width="166" height="118" rx="6" class="box-soft"/>
<text x="402" y="286" class="t-head">PCIe root ports</text>
<text x="402" y="304" class="t-small">NVMe link: ASPM L1.2,</text>
<text x="402" y="320" class="t-small">same as Linux</text>
<rect x="26" y="424" width="262" height="38" rx="6" class="box"/>
<text x="38" y="447" class="t-small">Off-package: I219 PHY, NVMe, Wi-Fi/BT</text>
<rect x="300" y="430" width="14" height="14" rx="3" class="box-block"/><text x="322" y="442" class="t-small">blocked S0ix (now fixed)</text>
<rect x="480" y="430" width="14" height="14" rx="3" class="box-accent"/><text x="502" y="442" class="t-small">power controller</text>
<rect x="630" y="430" width="14" height="14" rx="3" class="box-soft"/><text x="652" y="442" class="t-small">checked, not a blocker</text>
</svg>
</div>
<figcaption>Every red box was one independent reason the chip could not reach S0ix. They were found one at a time, because each one hid the next.</figcaption>
</figure>
</section>
<!-- ============ GATE ============ -->
<section id="gate">
<span class="kicker">Part 3</span>
<h2>The S0ix gate</h2>
<div class="prose">
<p>The most useful mental model is a gate with many inputs. The PMC asserts <code>SLP_S0#</code> only when every input says "ready". It also <em>latches</em> which inputs were ready at the moment the package reached C10, and Linux's <code>pmc_core</code> driver prints the list it expects for each S0ix substate. Comparing FreeBSD's latched bits with Linux's list, register by register, is how the last blockers were found.</p>
</div>
<figure>
<div class="fig-box">
<svg viewBox="0 0 900 380" role="img" aria-label="An AND gate inside the PMC: SLP_S0 is asserted only when every input is ready. Inputs are cores idle, render and media GT in RC6, no blocking LTR, GbE power gated, xHCI power gated, IO tile conditions met, driverless functions in D3, and no wake event pending">
<defs>
<marker id="ar2" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="head"/></marker>
</defs>
<g>
<rect x="20" y="20"  width="330" height="34" rx="6" class="box-fixed"/><text x="32" y="42">All cores in C6/C7, package PC10</text><text x="340" y="42" text-anchor="end" class="t-mono">0002</text>
<rect x="20" y="62"  width="330" height="34" rx="6" class="box-fixed"/><text x="32" y="84">Render GT and media GT in RC6</text><text x="340" y="84" text-anchor="end" class="t-mono">drm, vmap</text>
<rect x="20" y="104" width="330" height="34" rx="6" class="box-fixed"/><text x="32" y="126">No device LTR shorter than S0ix exit</text><text x="340" y="126" text-anchor="end" class="t-mono">em, pmc</text>
<rect x="20" y="146" width="330" height="34" rx="6" class="box-fixed"/><text x="32" y="168">GBE_PGD0_PG_STS: Ethernet gated</text><text x="340" y="168" text-anchor="end" class="t-mono">em</text>
<rect x="20" y="188" width="330" height="34" rx="6" class="box-fixed"/><text x="32" y="210">XHCI_PGD0_PG, USB PLLs off</text><text x="340" y="210" text-anchor="end" class="t-mono">xhci</text>
<rect x="20" y="230" width="330" height="34" rx="6" class="box-fixed"/><text x="32" y="252">IOE_COND_MET: Type-C in D3cold</text><text x="340" y="252" text-anchor="end" class="t-mono">_S0W</text>
<rect x="20" y="272" width="330" height="34" rx="6" class="box-fixed"/><text x="32" y="294">NPU, Thunderbolt DMA in D3</text><text x="340" y="294" text-anchor="end" class="t-mono">pci quirk</text>
<rect x="20" y="314" width="330" height="34" rx="6" class="box-fixed"/><text x="32" y="336">CPUs stay parked between events</text><text x="340" y="336" text-anchor="end" class="t-mono">wake loop</text>
</g>
<g class="ln">
<path d="M350,37 H430 V150 H470" class="ln"/>
<path d="M350,79 H420 V160 H470" class="ln"/>
<path d="M350,121 H410 V170 H470" class="ln"/>
<path d="M350,163 H470" class="ln"/>
<path d="M350,205 H410 V190 H470" class="ln"/>
<path d="M350,247 H420 V200 H470" class="ln"/>
<path d="M350,289 H430 V210 H470" class="ln"/>
<path d="M350,331 H440 V220 H470" class="ln"/>
</g>
<rect x="456" y="112" width="356" height="140" rx="12" class="box-accent" style="fill:none;stroke-dasharray:6 5"/>
<text x="470" y="130" class="t-small">inside the PMC</text>
<path d="M470,140 H520 A45,45 0 0 1 520,230 H470 Z" class="box"/>
<text x="505" y="190" text-anchor="middle" class="t-head">AND</text>
<line x1="565" y1="185" x2="650" y2="185" class="ln" marker-end="url(#ar2)"/>
<rect x="652" y="160" width="146" height="52" rx="8" class="box-sleep"/>
<text x="725" y="182" text-anchor="middle" class="t-head">SLP_S0# asserted</text>
<text x="725" y="200" text-anchor="middle" class="t-small">fabric, PLLs off; DRAM self-refresh</text>
</svg>
</div>
<figcaption>Each input on the left is a condition that was false on FreeBSD at some point. The label on the right of each input names the fix that made it true. While any input is false, the package can be in PC10 and SLP_S0 still stays at 0%, which is exactly what we saw for most of the project.</figcaption>
</figure>
</section>
<!-- ============ JOURNEY ============ -->
<section id="journey">
<span class="kicker">Part 4</span>
<h2>The investigation, in the order it happened</h2>
<div class="prose">
<p>Each step removed one blocker and exposed the next. The left column shows the deepest state the chip reached during a suspend after that step, with the processor package's power reading.</p>
</div>
<div class="steps">
<div class="step">
<div class="state"><span class="pc bad">PC0</span><span class="w">no residency at all</span></div>
<div class="what">
<h3>Starting point: nothing sleeps</h3>
<p>After a two-hour suspend, both residency counters in the ACPI LPIT table were zero. Even at runtime the package never left C0: Bluetooth audio transfers caused about 1810 USB interrupts per second, and the <code>virtual_oss</code> audio daemon kept the HD Audio DMA running at about 940 per second. Stopping both let the idle package reach PC8 at runtime, but suspend stayed at PC0.</p>
</div>
</div>
<div class="step">
<div class="state"><span class="pc bad">PC0</span><span class="w">cores 99% CC6/7</span></div>
<div class="what">
<h3>The CPUs: one core spinning on a lock</h3>
<p>A measurement module showed every core asleep except one, a different one each time, stuck at 0% deep idle. Its stack showed a clock thread spinning on a mutex. The cause was Giant held across the whole sleep (next section). Parking every CPU fixed the cores, but the package still showed PC0 at about 2.45 W.</p>
<div class="fixchip"><span class="chip fixed">acpi: park all CPUs</span></div>
</div>
</div>
<div class="step">
<div class="state"><span class="pc mid">PC2</span><span class="w">97.9%, i915 not loaded</span></div>
<div class="what">
<h3>Bisected to the graphics driver</h3>
<p>One boot without the i915 driver reached PC2 for the first time. Two bugs were behind it. LinuxKPI told i915 that suspend-to-idle was S3, and drm-kmod had compiled out, with <code>#ifdef __linux__</code>, the early return that keeps RC6 on during suspend-to-idle. So every suspend switched the render GT's RC6 off and left it running.</p>
<div class="fixchip"><span class="chip fixed">linuxkpi: S0 for s2idle</span><span class="chip fixed">i915: keep RC6</span></div>
</div>
</div>
<div class="step">
<div class="state"><span class="pc mid">PC2</span><span class="w">≈ 2.6 W</span></div>
<div class="what">
<h3>The media GT: a cache bug that looked like a missing driver</h3>
<p>FreeBSD skipped the second GT entirely, blaming the missing MEI driver. Five experimental modes later, the real cause turned out to be LinuxKPI's <code>vmap()</code> ignoring write-combining: the GuC never saw the messages i915 wrote to it. With that fixed, the media GT came up exactly as on Linux. The package still stayed at PC2, so something else was also holding it.</p>
<div class="fixchip"><span class="chip fixed">linuxkpi: vmap() memory attribute</span><span class="chip fixed">i915: set up media GT</span></div>
</div>
</div>
<div class="step">
<div class="state"><span class="pc mid">PC8</span><span class="w">93%, 2.2 W</span></div>
<div class="what">
<h3>Device bisect: the NPU</h3>
<p>PC8 appeared only on the first suspend after the setup script had written D3 to a few driverless PCI functions. The NPU (AI accelerator) has no FreeBSD driver, so it sat in D0 forever and capped the package at PC2. Linux forces it to D3 on this chip.</p>
<div class="fixchip"><span class="chip work">setup script, later the PCI quirk</span></div>
</div>
</div>
<div class="step">
<div class="state"><span class="pc good">PC10</span><span class="w">98%, SLP_S0 0%</span></div>
<div class="what">
<h3>Ethernet: power gating needs a handshake</h3>
<p>Keeping single devices in D0 while everything else went to D3 pointed at the Intel I219 Ethernet. Linux runs an "S0ix entry flow" that asks the Management Engine to power-gate the GbE block; FreeBSD just dropped it into D3. Porting that flow reached PC10, but SLP_S0 stayed at zero.</p>
<div class="fixchip"><span class="chip fixed">e1000: S0ix flows</span></div>
</div>
</div>
<div class="step">
<div class="state"><span class="pc good">PC10</span><span class="w">SLP_S0 still 0%</span></div>
<div class="what">
<h3>Comparing latched PMC bits with Linux</h3>
<p>From here the package was fine and only the PMC said no. Diffing its latched requirement bits against a Linux capture named the culprits: the Type-C xHCI was only in D3hot because FreeBSD used <code>_S3D</code> instead of <code>_S0W</code>, so the firmware never powered the Type-C subsystem off; the south xHCI kept its USB links in U0; and one LTR of 189 µs from the Ethernet link stayed active.</p>
<div class="fixchip"><span class="chip fixed">acpi: _S0W</span><span class="chip fixed">xhci: U3 + save state</span><span class="chip fixed">em: release LTR</span><span class="chip fixed">intel_pmc: LTR ignore</span></div>
</div>
</div>
<div class="step">
<div class="state"><span class="pc good">S0ix</span><span class="w">SLP_S0 99%, 1.3 W</span></div>
<div class="what">
<h3>S0ix reached, then made to stay</h3>
<p>A 121-second suspend held SLP_S0 for 99.06% of the time, the same as Linux on this laptop. But the embedded controller raised an SCI every few seconds and each one ended the suspend. The wake loop now handles those and goes back to sleep; only the lid, a button or a key wake the system.</p>
<div class="fixchip"><span class="chip fixed">acpi: wake loop</span><span class="chip fixed">atkbd: keypress wakes</span></div>
</div>
</div>
<div class="step">
<div class="state"><span class="pc good">S0ix</span><span class="w">99%, no setup script</span></div>
<div class="what">
<h3>Making it work out of the box</h3>
<p>Undoing each runtime setting one at a time showed that only the driverless NPU and the two Thunderbolt DMA functions mattered. A PCI quirk now puts them into D3 whenever no driver is attached. A fresh boot reached 99% with no manual steps.</p>
<div class="fixchip"><span class="chip fixed">pci: D3 for driverless functions</span></div>
</div>
</div>
</div>
</section>
<!-- ============ GIANT ============ -->
<section id="giant">
<span class="kicker">Part 5 · Mechanism</span>
<h2>CPU parking: why one lock kept the whole chip awake</h2>
<div class="prose">
<p>FreeBSD's suspend code takes Giant (through <code>bus_topo_lock()</code>) before suspending devices and holds it until after resume. With S3 that never mattered: the other CPUs are powered off. With suspend-to-idle the other CPUs keep running their idle loops, and any thread that wants Giant, for example a clock callout or the console redraw, sees an owner that is <em>running</em> and spins, waiting for a release that only comes after resume.</p>
</div>
<figure>
<div class="fig-box">
<svg viewBox="0 0 900 300" role="img" aria-label="Before: cpu0 sleeps in MWAIT holding Giant while cpu9 spins on Giant in C0, so the package stays in PC0. After: every CPU is parked in MWAIT inside a rendezvous and nothing runs">
<defs>
<marker id="ar3" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="head"/></marker>
</defs>
<text x="20" y="26" class="t-head">Before: other CPUs keep running</text>
<rect x="20" y="44" width="180" height="70" rx="8" class="box-sleep"/>
<text x="110" y="68" text-anchor="middle" class="t-head">cpu0</text>
<text x="110" y="86" text-anchor="middle" class="t-small">suspend thread in MWAIT</text>
<text x="110" y="102" text-anchor="middle" class="t-small">owns Giant</text>
<rect x="250" y="44" width="180" height="70" rx="8" class="box-block"/>
<text x="340" y="68" text-anchor="middle" class="t-head">cpu9</text>
<text x="340" y="86" text-anchor="middle" class="t-small">callout wants Giant</text>
<text x="340" y="102" text-anchor="middle" class="t-small">spins in C0, forever</text>
<path d="M250,79 H202" class="ln-block" marker-end="url(#ar3)"/>
<text x="226" y="132" text-anchor="middle" class="t-small">"owner is running, keep spinning"</text>
<rect x="20" y="150" width="410" height="40" rx="8" class="box-block"/>
<text x="225" y="175" text-anchor="middle" class="t-head">package held in PC0 for the whole suspend</text>
<line x1="455" y1="20" x2="455" y2="280" class="ln-muted dash"/>
<text x="480" y="26" class="t-head">After: every CPU parked in a rendezvous</text>
<g>
<rect x="480" y="44" width="92" height="56" rx="8" class="box-sleep"/><text x="526" y="68" text-anchor="middle" class="t-head">cpu0</text><text x="526" y="86" text-anchor="middle" class="t-mono">MWAIT</text>
<rect x="582" y="44" width="92" height="56" rx="8" class="box-sleep"/><text x="628" y="68" text-anchor="middle" class="t-head">cpu1</text><text x="628" y="86" text-anchor="middle" class="t-mono">MWAIT</text>
<rect x="684" y="44" width="92" height="56" rx="8" class="box-sleep"/><text x="730" y="68" text-anchor="middle" class="t-head">…</text><text x="730" y="86" text-anchor="middle" class="t-mono">MWAIT</text>
<rect x="786" y="44" width="92" height="56" rx="8" class="box-sleep"/><text x="832" y="68" text-anchor="middle" class="t-head">cpu13</text><text x="832" y="86" text-anchor="middle" class="t-mono">MWAIT</text>
</g>
<rect x="480" y="128" width="398" height="40" rx="8" class="box-accent"/>
<text x="679" y="153" text-anchor="middle" class="t-mono">s2idle_release (one cache line, monitored by all)</text>
<path d="M526,100 V126 M628,100 V126 M730,100 V126 M832,100 V126" class="ln-muted"/>
<text x="480" y="196" class="t-small">Interrupts are disabled; MWAIT_INTRBREAK still lets a pending interrupt end the wait.</text>
<text x="480" y="214" class="t-small">The first CPU that wakes writes s2idle_release, which wakes all the others.</text>
<rect x="480" y="232" width="398" height="40" rx="8" class="box-fixed"/>
<text x="679" y="257" text-anchor="middle" class="t-head">nothing runs: cores CC6/CC7 ≥ 99.4%</text>
</svg>
</div>
<figcaption>Parking with interrupts disabled means no thread can run at all, so nothing can spin. Each CPU uses its deepest <code>_CST</code> state directly, ignoring the runtime heuristics that would otherwise pick a shallow state right after a busy period.</figcaption>
</figure>
<div class="callout">A detail that took a while: the rendezvous must be entered with interrupts <em>enabled</em>, or it can deadlock against a CPU that holds the IPI lock and waits for us. The rendezvous then runs the parking function inside a spinlock section, so every CPU still parks with interrupts off.</div>
</section>
<!-- ============ GPU ============ -->
<section id="gpu">
<span class="kicker">Part 6 · Mechanism</span>
<h2>Graphics: RC6 and the write-combining bug</h2>
<div class="prose">
<p><strong>RC6.</strong> The Linux i915 driver, which FreeBSD runs through drm-kmod and LinuxKPI, has a rule in <code>intel_gt_suspend_late()</code>: for suspend-to-idle, return early and leave RC6 enabled, so the GPU can sleep with everything else. drm-kmod had wrapped that check in <code>#ifdef __linux__</code>, so on FreeBSD every suspend disabled RC6 and the render GT sat awake in RC0. The fix reads LinuxKPI's <code>pm_suspend_target_state</code>, which already says whether this is suspend-to-idle or S3.</p>
<p><strong>The media GT.</strong> Since Meteor Lake, video lives on a separate GT. drm-kmod skipped it on FreeBSD because its GuC never answered and the missing MEI driver was blamed. The actual reason is a memory-caching mismatch.</p>
</div>
<figure>
<div class="fig-box">
<svg viewBox="0 0 900 290" role="img" aria-label="The CPU writes a GuC message. With a cached mapping it stays in the CPU cache and the media GT, which does not snoop caches, reads stale memory. With write-combining the write goes to memory and the GuC sees it">
<defs>
<marker id="ar4" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="head"/></marker>
</defs>
<text x="20" y="26" class="t-head">Before: vmap() ignored the requested attribute (cached)</text>
<rect x="20" y="44" width="120" height="56" rx="8" class="box"/><text x="80" y="68" text-anchor="middle" class="t-head">i915 on CPU</text><text x="80" y="86" text-anchor="middle" class="t-small">writes request</text>
<line x1="140" y1="72" x2="188" y2="72" class="ln" marker-end="url(#ar4)"/>
<rect x="190" y="44" width="120" height="56" rx="8" class="box-block"/><text x="250" y="68" text-anchor="middle" class="t-head">CPU cache</text><text x="250" y="86" text-anchor="middle" class="t-small">message stays here</text>
<rect x="360" y="44" width="110" height="56" rx="8" class="box"/><text x="415" y="68" text-anchor="middle" class="t-head">memory</text><text x="415" y="86" text-anchor="middle" class="t-small">old contents</text>
<line x1="572" y1="72" x2="472" y2="72" class="ln-block" marker-end="url(#ar4)"/>
<text x="522" y="64" text-anchor="middle" class="t-small">reads, no snoop</text>
<rect x="574" y="44" width="150" height="56" rx="8" class="box-block"/><text x="649" y="68" text-anchor="middle" class="t-head">media GT GuC</text><text x="649" y="86" text-anchor="middle" class="t-small">never sees request</text>
<text x="740" y="76" class="t-small">→ timeout, GPU wedged</text>
<line x1="20" y1="130" x2="880" y2="130" class="ln-muted dash"/>
<text x="20" y="160" class="t-head">After: write-combining honoured</text>
<rect x="20" y="178" width="120" height="56" rx="8" class="box"/><text x="80" y="202" text-anchor="middle" class="t-head">i915 on CPU</text><text x="80" y="220" text-anchor="middle" class="t-small">writes request</text>
<path d="M140,206 C220,250 300,250 358,214" class="ln-fixed" marker-end="url(#ar4)"/>
<text x="250" y="262" text-anchor="middle" class="t-small">bypasses the cache</text>
<rect x="360" y="178" width="110" height="56" rx="8" class="box-fixed"/><text x="415" y="202" text-anchor="middle" class="t-head">memory</text><text x="415" y="220" text-anchor="middle" class="t-small">request present</text>
<line x1="572" y1="206" x2="472" y2="206" class="ln-fixed" marker-end="url(#ar4)"/>
<rect x="574" y="178" width="150" height="56" rx="8" class="box-fixed"/><text x="649" y="202" text-anchor="middle" class="t-head">media GT GuC</text><text x="649" y="220" text-anchor="middle" class="t-small">answers</text>
<text x="740" y="210" class="t-small">→ GT1 up, RC6 100%</text>
</svg>
</div>
<figcaption>The media GT does not snoop CPU caches (Intel workaround Wa_22016122933), so i915 maps its message buffers write-combining. LinuxKPI's <code>vmap()</code> ignored that request and mapped them cached. The fix enters temporary page entries that carry the requested attribute, the same technique <code>linuxkpi_vmap_pfn()</code> already used.</figcaption>
</figure>
<div class="prose">
<p>Without MEI, only the GSC proxy fails, which content protection needs. Linux without MEI logs the same "GSC proxy handler failed to init" error and works the same way. The drm-kmod patch enables the media GT by default only on a kernel with the <code>vmap()</code> fix; <code>hw.i915kms.media_gt</code> overrides it.</p>
</div>
</section>
<!-- ============ LTR ============ -->
<section id="ltr">
<span class="kicker">Part 7 · Mechanism</span>
<h2>Latency tolerance: a promise nobody withdrew</h2>
<div class="prose">
<p>A device with an active link tells the PMC how long it can wait for memory. The I219 Ethernet reported 189 µs while the cable was connected, and it never withdrew that promise when the system suspended: the driver only updates it on link changes. S0ix takes longer than 189 µs to leave, so the PMC refused to enter it.</p>
</div>
<figure>
<div class="fig-box">
<svg viewBox="0 0 900 230" role="img" aria-label="Devices report LTRs to the PMC. The PMC takes the smallest and compares it with the S0ix exit latency. Ethernet's 189 microseconds blocked it; the em fix reports no requirement at suspend and intel_pmc ignores remaining LTRs except the Management Engine's">
<defs>
<marker id="ar5" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="head"/></marker>
</defs>
<rect x="20" y="20" width="220" height="44" rx="8" class="box-block"/><text x="32" y="47">GbE: <tspan class="t-mono">189 µs</tspan></text><text x="230" y="47" text-anchor="end" class="t-small">active link</text>
<rect x="20" y="74" width="220" height="44" rx="8" class="box"/><text x="32" y="101">IO tile PMC: <tspan class="t-mono">5.6 ms</tspan></text>
<rect x="20" y="128" width="220" height="44" rx="8" class="box"/><text x="32" y="155">ME: always honoured</text>
<rect x="20" y="182" width="220" height="40" rx="8" class="box-soft"/><text x="32" y="207" class="t-small">other IP blocks: no requirement</text>
<path d="M240,42 H300 V110 H338 M240,96 H300 M240,150 H300 V110 M240,202 H300 V150" class="ln"/>
<line x1="300" y1="110" x2="338" y2="110" class="ln" marker-end="url(#ar5)"/>
<rect x="340" y="70" width="190" height="80" rx="8" class="box-accent"/>
<text x="435" y="96" text-anchor="middle" class="t-head">PMC</text>
<text x="435" y="114" text-anchor="middle" class="t-small">smallest LTR, minus the</text>
<text x="435" y="130" text-anchor="middle" class="t-small">LTR_IGNORE mask</text>
<line x1="530" y1="110" x2="578" y2="110" class="ln" marker-end="url(#ar5)"/>
<rect x="580" y="70" width="300" height="80" rx="8" class="box"/>
<text x="596" y="96">S0ix allowed if that value is</text>
<text x="596" y="114">longer than the S0ix exit latency</text>
<text x="596" y="136" class="t-small">189 µs was too short: no SLP_S0</text>
<text x="340" y="185" class="t-small" style="fill:var(--fixed)">Fix 1 (em): write "no requirement" to the LTRV register at suspend</text>
<text x="340" y="205" class="t-small" style="fill:var(--fixed)">Fix 2 (intel_pmc): ignore every LTR except the ME's while suspended</text>
</svg>
</div>
<figcaption>Either fix alone was enough on this laptop: the em change reached 99.06% SLP_S0 with nothing ignored in the PMC. The intel_pmc change mirrors Linux's <code>pmc_core</code> default and protects against other devices with the same habit. The Management Engine's LTR is never ignored, because the ME may be doing real work while the host sleeps.</figcaption>
</figure>
</section>
<!-- ============ DEVICES ============ -->
<section id="devices">
<span class="kicker">Part 8</span>
<h2>Device power: four ways a device stayed awake</h2>
<div class="prose">
<p>The bus suspends every device that has a driver. Four devices still kept the platform awake, each for a different reason.</p>
</div>
<div class="concepts">
<div class="concept">
<span class="tag">Ethernet · em(4)</span>
<h3>D3 is not enough without the handshake</h3>
<p>The I219's MAC is shared with the Management Engine. Linux's e1000e asks the ME to put the GbE partition into dynamic power gating before D3 (the <code>H2ME</code> START_DPG request on Alder Lake and later), or programs the PHY and MAC directly on older chips. FreeBSD now runs the same flows on suspend and resume. <code>dev.em.0.s0ix=0</code> turns them off.</p>
</div>
<div class="concept">
<span class="tag">Type-C xHCI · ACPI</span>
<h3>Choosing the D-state: _S3D versus _S0W</h3>
<p>For suspend-to-idle FreeBSD asked <code>_S3D</code>, which answers "D3hot" for this controller. <code>_S0W</code> answers "D3cold". Only in D3cold does the firmware's power-resource <code>_OFF</code> method run and power the whole Type-C subsystem down. FreeBSD now lets <code>_S0W</code> take a device deeper than <code>_S3D</code>, as Linux does.</p>
</div>
<div class="concept">
<span class="tag">USB · xhci(4)</span>
<h3>Links must be suspended before the controller</h3>
<p>FreeBSD halted and reset the controller with every USB link still active (U0). Linux suspends each port link to U3 first, then halts, then runs Controller Save State, which lets the platform power-gate the controller. FreeBSD now does the same, and skips the reset because resume resets anyway. <code>hw.usb.xhci.suspend_u3=0</code> restores the old behaviour.</p>
</div>
<div class="concept">
<span class="tag">NPU, GNA, IPU, Thunderbolt DMA · pci(4)</span>
<h3>Devices without drivers stay in D0</h3>
<p>The bus only powers down devices that have a driver. A new PCI quirk, <code>PCI_QUIRK_D3_NODRIVER</code>, puts listed Intel functions into D3 whenever no driver is attached: after probing, after a driver detaches and after every resume. The IDs come from Linux's <code>mtl_d3_fixup()</code> and <code>arl_h_d3_fixup()</code>, plus the two Thunderbolt DMA functions.</p>
</div>
</div>
<div class="callout block">The NPU in D0 kept the package at PC2. The Thunderbolt DMA functions in D0 let the package reach PC10 but still stopped SLP_S0. Both kinds of symptom appear in this project: a blocker on the compute side shows up in package C-states, a blocker on the SoC or IO side shows up only in SLP_S0.</div>
</section>
<!-- ============ WAKE ============ -->
<section id="wake">
<span class="kicker">Part 9 · Mechanism</span>
<h2>The wake loop: telling events from wake-ups</h2>
<div class="prose">
<p>With every CPU parked, any interrupt ends the MWAIT. Most interrupts during suspend are not reasons to wake up: the embedded controller reports a battery or temperature change about every 4 seconds. Before the wake loop, each of those resumed the whole system. Now FreeBSD does what Linux's <code>s2idle_loop()</code> does: handle the event quietly, and park again unless it was a real wake event.</p>
</div>
<figure>
<div class="fig-box">
<svg viewBox="0 0 900 360" role="img" aria-label="Wake loop: CPUs parked; an interrupt wakes them; if a fixed button or RTC event is pending, resume. Otherwise process the event with timers still stopped; if a driver reported a wake event, resume; otherwise park again">
<defs>
<marker id="ar6" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="head"/></marker>
</defs>
<rect x="20" y="150" width="150" height="60" rx="30" class="box-sleep"/>
<text x="95" y="176" text-anchor="middle" class="t-head">All CPUs parked</text>
<text x="95" y="194" text-anchor="middle" class="t-small">MWAIT, deepest state</text>
<line x1="170" y1="180" x2="218" y2="180" class="ln" marker-end="url(#ar6)"/>
<text x="194" y="170" text-anchor="middle" class="t-small">interrupt</text>
<rect x="220" y="150" width="160" height="60" rx="8" class="box"/>
<text x="300" y="174" text-anchor="middle" class="t-head">Fixed event?</text>
<text x="300" y="192" text-anchor="middle" class="t-small">power/sleep button, RTC</text>
<line x1="380" y1="180" x2="428" y2="180" class="ln" marker-end="url(#ar6)"/>
<text x="404" y="170" text-anchor="middle" class="t-small">no</text>
<rect x="430" y="140" width="200" height="80" rx="8" class="box-accent"/>
<text x="530" y="164" text-anchor="middle" class="t-head">Process events</text>
<text x="530" y="182" text-anchor="middle" class="t-small">SCI, GPE method, EC query,</text>
<text x="530" y="198" text-anchor="middle" class="t-small">notify handlers; timers stay off</text>
<line x1="630" y1="180" x2="678" y2="180" class="ln" marker-end="url(#ar6)"/>
<rect x="680" y="150" width="200" height="60" rx="8" class="box"/>
<text x="780" y="174" text-anchor="middle" class="t-head">Wake event reported?</text>
<text x="780" y="192" text-anchor="middle" class="t-small">acpi_s2idle_wakeup_event()</text>
<path d="M780,210 V300 H95 V212" class="ln-sleep" marker-end="url(#ar6)"/>
<text x="437" y="292" text-anchor="middle" class="t-small" style="fill:var(--sleep)">no: park again (509 times in a 35-minute test)</text>
<path d="M780,150 V72" class="ln-fixed" marker-end="url(#ar6)"/>
<text x="790" y="130" class="t-small" style="fill:var(--fixed)">yes</text>
<path d="M300,150 V100 H780" class="ln-fixed"/>
<text x="310" y="124" class="t-small" style="fill:var(--fixed)">yes</text>
<rect x="760" y="30" width="120" height="40" rx="20" class="box-fixed"/>
<text x="820" y="55" text-anchor="middle" class="t-head">Resume</text>
<text x="20" y="40" class="t-small">Wake events: lid opened · power or sleep button · keypress (atkbd)</text>
<text x="20" y="58" class="t-small">· Notify(device, 0x02) "Device Wake" from any wake GPE</text>
</svg>
</div>
<figcaption>The interesting design choice is in the middle box. Event processing runs with interrupts on but the event timers still stopped, so no callout fires against suspended hardware. That works because interrupt threads and task queues are woken by IPIs, the EC driver already polls while suspended, and <code>AcpiOsSleep()</code> busy-waits while the timers are stopped. A task that blocks anyway is caught by a 2-second timeout, which resumes the system.</figcaption>
</figure>
<div class="prose">
<p>Two more pieces make it work on this ThinkPad. The EC's GPE stays enabled for wake while suspended, because the lid and power button arrive through EC queries, and the lid and button drivers report "wake" instead of acting on the event. Otherwise the power-button press that wakes the laptop would also power it off. The keyboard controller has no suspend method, so its interrupt handler reports a keypress as a wake event too.</p>
</div>
</section>
<!-- ============ SEQUENCE ============ -->
<section id="sequence">
<span class="kicker">Part 10</span>
<h2>One suspend, start to finish</h2>
<div class="prose">
<p>What happens between <code>zzz</code> and the screen coming back, with the patched pieces marked. Resume runs the same steps in reverse.</p>
</div>
<div class="tablewrap">
<table>
<thead><tr><th>Step</th><th>Layer</th><th>What happens</th><th>Patched</th></tr></thead>
<tbody>
<tr><td class="num">1</td><td>userland</td><td><code>zzz</code> asks for the "suspend" sleep type, which is suspend-to-idle here (<code>kern.power.suspend</code>).</td><td></td></tr>
<tr><td class="num">2</td><td>kernel</td><td>LinuxKPI tells drm drivers the target is S0 with suspend-to-idle, not S3.</td><td>linuxkpi</td></tr>
<tr><td class="num">3</td><td>kernel</td><td>Processes are stopped; <code>acpi_EnterSleepState()</code> takes Giant.</td><td></td></tr>
<tr><td class="num">4</td><td>drivers</td><td>The device tree is suspended. i915 keeps RC6 on and parks both GTs; em runs the S0ix entry flow and drops its LTR; xhci moves links to U3, halts and saves state; the EC GPE is armed for wake.</td><td>drm, em, xhci, ec</td></tr>
<tr><td class="num">5</td><td>PCI / ACPI</td><td>Each device goes to the deepest state <code>_S3D</code>/<code>_S0W</code> allow; power resources turn off (Type-C to D3cold). Driverless NPU and Thunderbolt DMA are already in D3.</td><td>acpi, pci</td></tr>
<tr><td class="num">6</td><td>intel_pmc</td><td>Last suspend hook: save the LTR ignore mask, ignore every LTR except the ME's, record the SLP_S0 counter.</td><td>intel_pmc</td></tr>
<tr><td class="num">7</td><td>ACPI</td><td>LPS0 <code>_DSM</code> calls tell the firmware the display is off and the system is entering low power.</td><td></td></tr>
<tr><td class="num">8</td><td>kernel</td><td>Event timers stop; only the SCI stays unmasked; wake GPEs are enabled.</td><td></td></tr>
<tr><td class="num">9</td><td>CPU</td><td>Every CPU parks in MWAIT. The wake loop runs until a real wake event.</td><td>acpi, atkbd</td></tr>
<tr><td class="num">10</td><td>hardware</td><td>Package goes to PC10; the PMC sees every requirement met and asserts SLP_S0: S0ix.</td><td></td></tr>
</tbody>
</table>
</div>
</section>
<!-- ============ PATCHES ============ -->
<section id="patches">
<span class="kicker">Part 11</span>
<h2>The thirteen patches</h2>
<div class="prose">
<p>Eleven FreeBSD kernel commits and two drm-kmod commits, each authored by Daniel Niculescu and sponsored by Este Systems FZC LLC. The five smallest are open as GitHub pull requests on <code>freebsd/freebsd-src</code>; three go to Phabricator review; the drm-kmod pair follows once the <code>vmap()</code> fix is merged.</p>
</div>
<div class="patches">
<div class="patch"><span class="n">01</span><div class="body"><span class="subj">linuxkpi: keep acpi_target_system_state() at S0 for suspend-to-idle</span><span class="meta">sys/compat/linuxkpi · <a href="https://github.com/freebsd/freebsd-src/pull/2629">PR #2629</a></span><p>Linux never reports S3 during suspend-to-idle, and i915 uses that value to decide how deep to power down. FreeBSD reported S3.</p></div></div>
<div class="patch"><span class="n">02</span><div class="body"><span class="subj">linuxkpi: honour the memory attribute in vmap()</span><span class="meta">sys/compat/linuxkpi · <a href="https://github.com/freebsd/freebsd-src/pull/2630">PR #2630</a></span><p>Write-combining mappings were silently cached. That broke the media GT's GuC and, behind it, media GT power management.</p></div></div>
<div class="patch"><span class="n">03</span><div class="body"><span class="subj">acpi: use _S0W to pick device D-states for suspend-to-idle</span><span class="meta">sys/dev/acpica · <a href="https://github.com/freebsd/freebsd-src/pull/2631">PR #2631</a></span><p>Devices may go as deep as <code>_S0W</code> allows, so the Type-C controller reaches D3cold and the firmware powers the subsystem off.</p></div></div>
<div class="patch"><span class="n">04</span><div class="body"><span class="subj">e1000: S0ix entry/exit flows for I219 on PCH Cannon Point and later</span><span class="meta">sys/dev/e1000 · Phabricator</span><p>Port of Linux e1000e's flows that power-gate the Ethernet block through the Management Engine.</p></div></div>
<div class="patch"><span class="n">05</span><div class="body"><span class="subj">em: report no LTR requirement while suspended</span><span class="meta">sys/dev/e1000 · Phabricator</span><p>Withdraws the 189 µs link LTR at suspend and recomputes it after resume.</p></div></div>
<div class="patch"><span class="n">06</span><div class="body"><span class="subj">xhci: suspend root hub ports and save state before system suspend</span><span class="meta">sys/dev/usb/controller · <a href="https://github.com/freebsd/freebsd-src/pull/2632">PR #2632</a></span><p>Links to U3, halt, Controller Save State: the xHCI can be power gated.</p></div></div>
<div class="patch"><span class="n">07</span><div class="body"><span class="subj">intel_pmc: ignore LTRs during suspend-to-idle; add Arrow Lake</span><span class="meta">sys/dev/intel · Phabricator</span><p>Linux's <code>pmc_core</code> behaviour, a per-suspend SLP_S0 report in dmesg, and Arrow Lake/Meteor Lake support.</p></div></div>
<div class="patch"><span class="n">08</span><div class="body"><span class="subj">acpi: suspend-to-idle with all CPUs parked, and a wake loop</span><span class="meta">sys/dev/acpica · Phabricator + freebsd-acpi@</span><p>The two mechanisms from Parts 5 and 9, plus the EC, button and lid integration.</p></div></div>
<div class="patch"><span class="n">09</span><div class="body"><span class="subj">atkbd: report keypresses as suspend-to-idle wake events</span><span class="meta">sys/dev/atkbdc · Phabricator, with 08</span><p>A key wakes the laptop.</p></div></div>
<div class="patch"><span class="n">10</span><div class="body"><span class="subj">acpi: check for intel_pmc(4) after suspend-to-idle on Intel</span><span class="meta">sys/dev/acpica · Phabricator, with 07</span><p>Removes a misleading "processor not supported" warning when intel_pmc is there to report the real result.</p></div></div>
<div class="patch"><span class="n">11</span><div class="body"><span class="subj">pci: put driverless Intel NPU, GNA, IPU and TBT DMA into D3</span><span class="meta">sys/dev/pci · <a href="https://github.com/freebsd/freebsd-src/pull/2633">PR #2633</a></span><p>The quirk that made S0ix work without any manual setup.</p></div></div>
<div class="patch"><span class="n">D1</span><div class="body"><span class="subj">i915: keep RC6 enabled across suspend-to-idle on FreeBSD</span><span class="meta">drm-kmod 6.12-lts</span><p>Restores the suspend-to-idle early return that was compiled out on FreeBSD.</p></div></div>
<div class="patch"><span class="n">D2</span><div class="body"><span class="subj">i915: set up the MTL/ARL standalone media GT on FreeBSD</span><span class="meta">drm-kmod 6.12-lts · after <a href="https://github.com/freebsd/freebsd-src/pull/2630">PR #2630</a> lands</span><p>Stops skipping the media GT; gated on the kernel version that has the <code>vmap()</code> fix, overridable with <code>hw.i915kms.media_gt</code>.</p></div></div>
</div>
</section>
<!-- ============ TOOLS ============ -->
<section id="tools">
<span class="kicker">Part 12</span>
<h2>Measuring it</h2>
<div class="prose">
<p>Almost every step above depended on seeing something the system does not normally show. These are the instruments that did that, and what each one is good for.</p>
</div>
<div class="tablewrap">
<table>
<thead><tr><th>Instrument</th><th>What it reads</th><th>What it answered</th></tr></thead>
<tbody>
<tr><td><code>intel_pmc</code> SLP_S0 counter</td><td><code>PWRMBASE + 0x193C</code>, 122 µs ticks</td><td>The final verdict: did the platform really reach S0ix, and for how much of the suspend.</td></tr>
<tr><td>Package C-state MSRs</td><td>PC2–PC10 residency, <code>0x60D</code>–<code>0x632</code></td><td>Whether the compute side was idle; tells compute blockers from SoC blockers.</td></tr>
<tr><td>Per-core C-state MSRs</td><td>CC1/CC6/CC7 per CPU</td><td>Found the single spinning CPU behind the Giant problem.</td></tr>
<tr><td>RAPL package energy</td><td>MSR <code>0x611</code></td><td>Proved PC0 was real (2.5 W). On this chip it stays near 1.3 W even in S0ix, the same as Linux, so it does not show true battery drain.</td></tr>
<tr><td>PMC latched LPM status</td><td>Requirement bits latched at PC10, SoC and IO PMCs</td><td>Register-by-register diff against Linux named the last blockers.</td></tr>
<tr><td><code>s0ixmon</code> (local module)</td><td>All of the above, sampled during suspend, plus each CPU's thread and stack at wake-up</td><td>The main research tool; never meant for upstream.</td></tr>
<tr><td>Linux reference capture</td><td><code>pmc_core</code> debugfs, <code>lspci</code>, RAPL, from a live USB</td><td>The target: PC10 94.7%, SLP_S0 59.4 of 60 s on the same laptop.</td></tr>
<tr><td>Test timer (local debug patch)</td><td>TSC-deadline timer on the suspending CPU</td><td>Unattended suspends that end after N ms, for repeatable A/B runs.</td></tr>
<tr><td>Bisect scripts</td><td>Per-device D3/D0 toggles, setup items undone one at a time</td><td>Found the NPU, em0 and Thunderbolt DMA blockers.</td></tr>
</tbody>
</table>
</div>
<div class="callout">A lesson repeated several times: runtime idle is not suspend. Hardware auto-demotion, interrupt rates and device states all differ, so a blocker test only counts if it runs in a real suspend.</div>
</section>
<!-- ============ OPS ============ -->
<section id="ops">
<span class="kicker">Part 13</span>
<h2>Living with it day to day</h2>
<div class="prose">
<p>Until the patches land upstream, the laptop runs a locally built kernel. A small script, <code>local-kernel.sh</code>, makes that repeatable after every base-system upgrade:</p>
</div>
<ol class="plain">
<li>It reads the git commit of the stock kernel that <code>pkg upgrade</code> installed, so the patched kernel always matches the installed userland.</li>
<li>It applies the kernel patches in a fresh worktree, builds GENERIC, and builds the patched drm-kmod modules and the GuC 70.83 firmware module against it. It uses one CPU fewer than the machine has, at the lowest priority.</li>
<li>It installs everything as <code>/boot/kernel.local</code>, keeps the previous build as <code>kernel.local.old</code>, writes a <code>BUILDINFO</code> file, and sets <code>kernel="kernel.local"</code> and <code>hw.i915kms.media_gt="1"</code> in <code>/boot/loader.conf</code>.</li>
</ol>
<div class="prose">
<p>The stock kernel in <code>/boot/kernel</code> is never touched and stays available from the loader menu. Useful settings: <code>hw.acpi.lid_switch_state=suspend_to_idle</code> to sleep on lid close; <code>debug.acpi.s2idle_last_wake</code> to see what woke the system; <code>dmesg | grep "SLP_S0 asserted"</code> for the result of the last suspend.</p>
</div>
</section>
<!-- ============ OPEN ============ -->
<section id="open">
<span class="kicker">Part 14</span>
<h2>Still open</h2>
<ul class="plain">
<li><strong>Real battery drain.</strong> RAPL cannot show it on this chip. An overnight suspend on battery, comparing the charge before and after, will give the true number.</li>
<li><strong>Upstream review.</strong> Pull requests #2629–#2633 are open; the em, intel_pmc and wake-loop changes go to Phabricator, and the wake-loop design to the freebsd-acpi mailing list for discussion.</li>
<li><strong>drm-kmod.</strong> The media-GT patch needs the <code>vmap()</code> fix merged and a real <code>__FreeBSD_version</code> number.</li>
<li><strong>GuC firmware.</strong> The media GT has only been tested with GuC 70.83; whether the packaged firmware also works is untested.</li>
<li><strong>Hibernation.</strong> FreeBSD only supports firmware hibernation (S4BIOS), which this laptop lacks. OS-driven hibernation would have to be built; postponed.</li>
</ul>
</section>
<!-- ============ GLOSSARY ============ -->
<section id="glossary">
<span class="kicker">Reference</span>
<h2>Glossary</h2>
<dl class="gloss">
<dt>ACPI</dt><dd>The firmware interface that describes devices, power states and events, as tables (FADT, DSDT, LPIT…) and methods the OS runs (<code>_PS3</code>, <code>_S0W</code>, <code>_DSM</code>…).</dd>
<dt>C-state / CCn / PCn</dt><dd>Idle states. CC is one core's state, PC the whole package's. Higher numbers are deeper.</dd>
<dt>_CST</dt><dd>ACPI table of a CPU's idle states with their MWAIT hints and latencies.</dd>
<dt>D0 / D3hot / D3cold</dt><dd>Device power states: on, low power with power still applied, and power removed.</dd>
<dt>EC</dt><dd>Embedded controller: the laptop's housekeeping microcontroller for battery, lid, keyboard and fans.</dd>
<dt>GPE</dt><dd>General-purpose event: an ACPI event bit that raises the SCI and runs an ACPI method.</dd>
<dt>Giant</dt><dd>FreeBSD's original global kernel lock, still protecting the device tree.</dd>
<dt>GT</dt><dd>A graphics engine block. Meteor and Arrow Lake have a render GT and a separate media GT.</dd>
<dt>GuC / HuC / GSC</dt><dd>Firmware microcontrollers in the GPU: scheduling and power (GuC), media (HuC), security and content protection (GSC).</dd>
<dt>LPIT</dt><dd>ACPI table listing the platform's low-power residency counters.</dd>
<dt>LPS0 _DSM</dt><dd>ACPI methods the OS calls on entering and leaving suspend-to-idle so the firmware can prepare the platform.</dd>
<dt>LTR</dt><dd>Latency Tolerance Reporting: how long a device can wait for memory service.</dd>
<dt>ME / MEI</dt><dd>Intel Management Engine, a separate controller in the SoC, and the driver interface to talk to it.</dd>
<dt>MWAIT / MONITOR</dt><dd>CPU instructions to enter an idle state until a monitored memory line changes or an interrupt arrives.</dd>
<dt>NPU</dt><dd>Neural processing unit, the AI accelerator; no FreeBSD driver yet.</dd>
<dt>PMC</dt><dd>Power Management Controller in the SoC; decides S0ix and asserts SLP_S0.</dd>
<dt>PMCSR</dt><dd>PCI power management control register; its low bits set the D-state.</dd>
<dt>RAPL</dt><dd>Running Average Power Limit: the CPU's energy counters, an estimate.</dd>
<dt>RC6</dt><dd>The GPU's idle power state.</dd>
<dt>S0ix / SLP_S0#</dt><dd>The deepest idle state inside S0, and the PMC signal that marks it.</dd>
<dt>SCI</dt><dd>System control interrupt: the single interrupt that carries all ACPI events.</dd>
<dt>suspend-to-idle</dt><dd>System suspend that keeps the platform in S0 and relies on S0ix, instead of firmware S3.</dd>
<dt>TCSS / IOE</dt><dd>Type-C subsystem and the IO tile that hosts it, with Thunderbolt and USB4.</dd>
<dt>U0 / U3</dt><dd>USB 3 link states: active and suspended.</dd>
<dt>write-combining</dt><dd>A memory type where CPU writes bypass the cache and go to memory in bursts; needed for devices that do not snoop caches.</dd>
</dl>
</section>
