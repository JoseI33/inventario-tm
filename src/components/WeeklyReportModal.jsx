import { useEffect, useState } from "react";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import "../weeklyReport.css";

const API = "http://localhost:3000";

function formatearFecha(fecha) {
  if (!fecha) return "Sin fecha";

  const [anio, mes, dia] = String(fecha)
    .slice(0, 10)
    .split("-");

  if (!anio || !mes || !dia) return fecha;

  return `${dia}/${mes}/${anio}`;
}

function nombreEquipo(equipo) {
  return [equipo.tipo, equipo.marca, equipo.modelo]
    .filter(Boolean)
    .join(" - ") || "Equipo sin descripción";
}

export default function WeeklyReportModal({
  semanaId,
  onCerrar,
}) {
  const [reporte, setReporte] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controlador = new AbortController();

    async function cargarReporte() {
      try {
        const respuesta = await fetch(
          `${API}/relevamientos/semanales/${semanaId}/reporte`,
          { signal: controlador.signal }
        );

        const datos = await respuesta.json();

        if (!respuesta.ok) {
          throw new Error(
            datos.error || "No se pudo cargar el reporte."
          );
        }

        if (!controlador.signal.aborted) {
          setReporte(datos);
        }
      } catch (err) {
        if (!controlador.signal.aborted) {
          setError(err.message);
        }
      } finally {
        if (!controlador.signal.aborted) {
          setCargando(false);
        }
      }
    }

    cargarReporte();

    return () => controlador.abort();
  }, [semanaId]);

  const guardarPDF = () => {
    if (!reporte) return;

    const pdf = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4",
    });

    const anchoPagina = pdf.internal.pageSize.getWidth();
    const altoPagina = pdf.internal.pageSize.getHeight();

    // Encabezado
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(16);
    pdf.setTextColor(23, 62, 104);

    pdf.text("TM ROLDAN SRL", 14, 18);

    pdf.setFontSize(12);
    pdf.text("REPORTE SEMANAL DEL TALLER", 14, 26);

    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(10);
    pdf.setTextColor(60, 70, 85);

    pdf.text(
      `Semana: ${formatearFecha(reporte.fecha_semana)}`,
      14,
      34
    );

    pdf.text(
      `Total de equipos: ${reporte.total_equipos}`,
      14,
      40
    );

    // Filas del reporte
    const filas = (reporte.equipos || []).map((equipo) => [
      equipo.interno?.trim()
        ? equipo.interno
        : "Sin interno",

      nombreEquipo(equipo),

      equipo.resumen || "Sin control",
    ]);

    if (filas.length === 0) {
      filas.push(["-", "-", "Sin registros para esta semana"]);
    }

    // Tabla automática
    autoTable(pdf, {
      startY: 47,

      head: [[
        "INTERNO",
        "EQUIPO",
        "ESTADO / UBICACION",
      ]],

      body: filas,

      theme: "striped",

      styles: {
        font: "helvetica",
        fontSize: 9,
        cellPadding: 3,
        overflow: "linebreak",
        valign: "middle",
      },

      headStyles: {
        fillColor: [23, 62, 104],
        textColor: [255, 255, 255],
        fontStyle: "bold",
      },

      alternateRowStyles: {
        fillColor: [244, 247, 251],
      },

      columnStyles: {
        0: { cellWidth: 24 },
        1: { cellWidth: 69 },
        2: { cellWidth: "auto" },
      },

      margin: {
        top: 15,
        right: 14,
        bottom: 18,
        left: 14,
      },

      didDrawPage: () => {
        const pagina =
          pdf.internal.getCurrentPageInfo().pageNumber;

        pdf.setFontSize(8);
        pdf.setTextColor(120, 130, 140);

        pdf.text(
          `Generado: ${new Date().toLocaleDateString("es-AR")}`,
          14,
          altoPagina - 9
        );

        pdf.text(
          `Página ${pagina}`,
          anchoPagina - 14,
          altoPagina - 9,
          { align: "right" }
        );
      },
    });

    const fechaArchivo =
      String(reporte.fecha_semana).slice(0, 10);

    pdf.save(`relevamiento_${fechaArchivo}.pdf`);
  };

  return (
    <div className="weekly-report-overlay">
      <section
        className="weekly-report-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="weekly-report-title"
      >
        <div className="weekly-report-header">
          <div>
            <span className="weekly-report-subtitulo">
              TM ROLDAN SRL
            </span>

            <h2 id="weekly-report-title">
              Reporte semanal del Taller
            </h2>

            <p>
              Semana:{" "}
              {reporte
                ? formatearFecha(reporte.fecha_semana)
                : "Cargando..."}
            </p>
          </div>

          <button
            type="button"
            className="weekly-report-cerrar"
            onClick={onCerrar}
            aria-label="Cerrar reporte"
          >
            ×
          </button>
        </div>

        <div className="weekly-report-contenido">
          {cargando && (
            <p className="weekly-report-mensaje">
              Cargando reporte semanal...
            </p>
          )}

          {error && (
            <p className="weekly-report-error">
              {error}
            </p>
          )}

          {!cargando && !error && reporte && (
            <>
              <div className="weekly-report-resumen">
                <div>
                  <span>Total de equipos</span>
                  <strong>{reporte.total_equipos}</strong>
                </div>
              </div>

              <div className="weekly-report-tabla-contenedor">
                <table className="weekly-report-tabla">
                  <thead>
                    <tr>
                      <th>Interno</th>
                      <th>Equipo</th>
                      <th>Estado / Ubicación</th>
                    </tr>
                  </thead>

                  <tbody>
                    {reporte.equipos.length === 0 ? (
                      <tr>
                        <td colSpan={3}>
                          No hay registros para esta semana.
                        </td>
                      </tr>
                    ) : (
                      reporte.equipos.map((equipo) => (
                        <tr key={equipo.equipo_id}>
                          <td>
                            <strong>
                              {equipo.interno?.trim()
                                ? equipo.interno
                                : "Sin interno"}
                            </strong>
                          </td>

                          <td>{nombreEquipo(equipo)}</td>

                          <td>
                            {equipo.resumen || "Sin control"}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <div className="weekly-report-acciones">
          <button
            type="button"
            className="weekly-report-cancelar"
            onClick={onCerrar}
          >
            Cerrar
          </button>

          <button
            type="button"
            className="weekly-report-descargar"
            onClick={guardarPDF}
            disabled={!reporte || cargando || Boolean(error)}
          >
            📄 Guardar en PDF
          </button>
        </div>
      </section>
    </div>
  );
}
