// Simulated PLC / signal controller. The domain never assumes a command executed:
// it only learns about it when this adapter calls runtime.ack(...).
export class SimulatedController {
  constructor({ defaultDelayMs = 150 } = {}) { this.defaultDelayMs = defaultDelayMs; this.behaviour = new Map(); this.timers = new Map(); }
  _b(id) { if (!this.behaviour.has(id)) this.behaviour.set(id, { next: null, sticky: null }); return this.behaviour.get(id); }
  // result: ACK | NACK | OFFLINE | TIMEOUT (never answers) ; delayMs => delayed ACK; AUTO clears sticky behaviour
  setBehaviour(id, { result, delayMs = 0, sticky = false }) {
    const b = this._b(id);
    if (result === 'AUTO') { b.sticky = null; b.next = null; return; }
    (sticky ? (b.sticky = { result, delayMs }) : (b.next = { result, delayMs }));
  }
  send(cmd, runtime) {
    const b = this._b(cmd.junction_id);
    const chosen = b.next ?? b.sticky ?? { result: 'ACK', delayMs: this.defaultDelayMs };
    b.next = null;
    this.respond(cmd.junction_id, cmd.command_id, chosen, runtime);
  }
  respond(id, commandId, { result, delayMs }, runtime) {
    const key = `${id}:${commandId}`;
    clearTimeout(this.timers.get(key)); this.timers.delete(key);
    if (result === 'TIMEOUT') return;                                   // silent controller
    if (result === 'OFFLINE') this._b(id).sticky = { result: 'TIMEOUT', delayMs: 0 };  // offline stays silent until AUTO
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      runtime.ack({ command_id: commandId, result }).catch((error) => console.error('Controller feedback failed', error));
    }, delayMs ?? (result === 'ACK' ? this.defaultDelayMs : 0)));
  }
}
