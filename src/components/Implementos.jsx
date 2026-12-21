import { useEffect, useMemo, useState } from "react";
import "../implementos.css";

const API = "http://localhost:3000";
const FORM_INICIAL = {
  interno: "",
  tipo: "",
  marca: "",
  modelo: "",
  numero_serie: "",
  estado: "DISPONIBLE",
  ubicacion_actual: "",
  observaciones: "",
};
const ESTADOS = [
  ["DISPONIBLE", "Disponible"],
  ["EN_USO", "En uso"],
  ["EN_REPARACION", "En reparación"],
  ["FUERA_DE_SERVICIO", "Fuera de servicio"],
];
const etiquetaEstado = (estado) =>
  ESTADOS.find(([valor]) => valor === estado)?.[1] ?? estado;

export default function Implementos({ onVolver }) {
  const [implementos, setImplementos] = useState([]);
  const [busqueda, setBusqueda] = useState("");
  const [mostrarFormulario, setMostrarFormulario] = useState(false);
  const [editandoId, setEditandoId] = useState(null);
  const [formulario, setFormulario] = useState(FORM_INICIAL);
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");
  const [mensaje, setMensaje] = useState("");

  useEffect(() => {
    let activo = true;
    fetch(`${API}/implementos`)
      .then(async (respuesta) => {
        const datos = await respuesta.json();
        if (!respuesta.ok) {
          throw new Error(datos.error || "No se pudieron consultar los implementos.");
        }
        return datos;
      })
      .then((datos) => { if (activo) setImplementos(datos); })
      .catch((err) => { if (activo) setError(err.message); })
      .finally(() => { if (activo) setCargando(false); });
    return () => { activo = false; };
  }, []);

  const filtrados = useMemo(() => {
    const termino = busqueda.trim().toLocaleLowerCase("es-AR");
    return implementos.filter((i) =>
      [i.interno, i.tipo, i.marca, i.modelo, i.numero_serie, i.ubicacion_actual]
        .some((valor) => String(valor ?? "").toLocaleLowerCase("es-AR").includes(termino))
    );
  }, [implementos, busqueda]);

  const resumen = {
    total: implementos.length,
    disponibles: implementos.filter((i) => i.estado === "DISPONIBLE").length,
    enUso: implementos.filter((i) => i.estado === "EN_USO").length,
    enReparacion: implementos.filter((i) => i.estado === "EN_REPARACION").length,
  };

  function iniciarAlta() {
    setFormulario({ ...FORM_INICIAL });
    setEditandoId(null);
    setError("");
    setMensaje("");
    setMostrarFormulario(true);
  }

  function iniciarEdicion(implemento) {
    const campos = Object.keys(FORM_INICIAL);
    const valores = {};
    for (const campo of campos) valores[campo] = implemento[campo] ?? "";
    setFormulario(valores);
    setEditandoId(implemento.id);
    setError("");
    setMensaje("");
    setMostrarFormulario(true);
  }

  function cambiarCampo(campo, valor) {
    setFormulario((actual) => ({ ...actual, [campo]: valor }));
  }

  async function guardarImplemento(evento) {
    evento.preventDefault();
    if (!formulario.tipo.trim()) {
      setError("Ingresá el tipo de implemento.");
      return;
    }
    setGuardando(true);
    setError("");
    setMensaje("");
    try {
      const esEdicion = editandoId !== null;
      const respuesta = await fetch(
        esEdicion ? `${API}/implementos/${editandoId}` : `${API}/implementos`,
        {
          method: esEdicion ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(formulario),
        }
      );
      const datos = await respuesta.json();
      if (!respuesta.ok) throw new Error(datos.error || "No se pudo guardar el implemento.");

      setImplementos((actuales) => esEdicion
        ? actuales.map((item) => item.id === datos.id ? datos : item)
        : [...actuales, datos]
      );
      setMostrarFormulario(false);
      setEditandoId(null);
      setFormulario({ ...FORM_INICIAL });
      setMensaje(esEdicion ? "Implemento actualizado correctamente." : "Implemento registrado correctamente.");
    } catch (err) {
      setError(err.message);
    } finally {
      setGuardando(false);
    }
  }

  return (
    <main className="panel panel-tabla implementos-panel">
      <button type="button" className="volver" onClick={onVolver}>← Volver</button>

      <header className="implementos-encabezado">
        <div>
          <span>CONTROL TM · INVENTARIO</span>
          <h2>Implementos</h2>
          <p>Inventario de accesorios y herramientas de trabajo sin motor ni horómetro.</p>
        </div>
        <button type="button" onClick={iniciarAlta}>+ Nuevo implemento</button>
      </header>

      <section className="implementos-resumen" aria-label="Resumen de implementos">
        <div><span>Total</span><strong>{resumen.total}</strong></div>
        <div><span>Disponibles</span><strong>{resumen.disponibles}</strong></div>
        <div><span>En uso</span><strong>{resumen.enUso}</strong></div>
        <div><span>En reparación</span><strong>{resumen.enReparacion}</strong></div>
      </section>

      {mensaje && <p className="implementos-exito" role="status">{mensaje}</p>}
      {error && <p className="implementos-error" role="alert">{error}</p>}

      {mostrarFormulario && (
        <form className="implementos-formulario" onSubmit={guardarImplemento}>
          <div className="implementos-formulario-titulo">
            <h3>{editandoId !== null ? "Editar implemento" : "Registrar implemento"}</h3>
            <button type="button" onClick={() => setMostrarFormulario(false)} disabled={guardando}>Cerrar</button>
          </div>
          <div className="implementos-form-grid">
            <label>Interno (opcional)
              <input value={formulario.interno} maxLength={30} onChange={(e) => cambiarCampo("interno", e.target.value)} placeholder="Ej.: 171" />
            </label>
            <label>Tipo de implemento *
              <input required value={formulario.tipo} maxLength={100} onChange={(e) => cambiarCampo("tipo", e.target.value)} placeholder="Ej.: Desmalezadora" />
            </label>
            <label>Marca
              <input value={formulario.marca} maxLength={100} onChange={(e) => cambiarCampo("marca", e.target.value)} />
            </label>
            <label>Modelo
              <input value={formulario.modelo} maxLength={100} onChange={(e) => cambiarCampo("modelo", e.target.value)} />
            </label>
            <label>Número de serie
              <input value={formulario.numero_serie} maxLength={100} onChange={(e) => cambiarCampo("numero_serie", e.target.value)} />
            </label>
            <label>Estado
              <select value={formulario.estado} onChange={(e) => cambiarCampo("estado", e.target.value)}>
                {ESTADOS.map(([valor, titulo]) => <option key={valor} value={valor}>{titulo}</option>)}
              </select>
            </label>
            <label className="implementos-campo-ancho">Ubicación actual
              <input value={formulario.ubicacion_actual} maxLength={150} onChange={(e) => cambiarCampo("ubicacion_actual", e.target.value)} placeholder="Ej.: Taller, Nucete, Castillo" />
            </label>
            <label className="implementos-campo-ancho">Observaciones
              <textarea rows={3} value={formulario.observaciones} onChange={(e) => cambiarCampo("observaciones", e.target.value)} placeholder="Estado general, reparaciones pendientes, accesorios..." />
            </label>
          </div>
          <div className="implementos-acciones">
            <button type="button" className="implementos-secundario" onClick={() => setMostrarFormulario(false)} disabled={guardando}>Cancelar</button>
            <button type="submit" disabled={guardando}>{guardando ? "Guardando..." : editandoId !== null ? "Guardar cambios" : "Registrar implemento"}</button>
          </div>
        </form>
      )}

      <div className="implementos-buscador">
        <input type="search" aria-label="Buscar implementos" placeholder="Buscar por interno, tipo, marca, modelo o ubicación..." value={busqueda} onChange={(e) => setBusqueda(e.target.value)} />
        <span>{filtrados.length} implementos</span>
      </div>

      {cargando ? (
        <p>Cargando implementos...</p>
      ) : filtrados.length === 0 ? (
        <p className="implementos-vacio">{implementos.length === 0 ? "Todavía no hay implementos registrados." : "No se encontraron implementos con esa búsqueda."}</p>
      ) : (
        <section className="implementos-lista" aria-label="Listado de implementos">
          {filtrados.map((item) => (
            <article className="implementos-card" key={item.id}>
              <div className="implementos-card-cabecera">
                <div>
                  <strong>{item.interno ? `Interno ${item.interno}` : "Sin interno"}</strong>
                  <h3>{item.tipo}</h3>
                  <p>{[item.marca, item.modelo].filter(Boolean).join(" · ") || "Sin marca o modelo"}</p>
                </div>
                <span className={`implementos-estado implementos-estado-${item.estado.toLowerCase()}`}>
                  {etiquetaEstado(item.estado)}
                </span>
              </div>
              <div className="implementos-card-datos">
                <span><b>Ubicación:</b> {item.ubicacion_actual || "Sin asignar"}</span>
                <span><b>N.º serie:</b> {item.numero_serie || "—"}</span>
              </div>
              {item.observaciones && <p className="implementos-observaciones">{item.observaciones}</p>}
              <button type="button" className="implementos-editar" onClick={() => iniciarEdicion(item)}>Editar implemento</button>
            </article>
          ))}
        </section>
      )}
    </main>
  );
}
