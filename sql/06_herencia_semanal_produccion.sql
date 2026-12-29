-- Control TM | Herencia semanal. Ejecutar completo en una sesion nueva.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, public;

DO $guardia$
BEGIN
  IF current_database() <> 'tmroldan' THEN
    RAISE EXCEPTION 'Destino no autorizado: %', current_database();
  END IF;
END;
$guardia$;

LOCK TABLE public.relevamientos_semanales IN SHARE MODE NOWAIT;
LOCK TABLE public.relevamientos_detalle IN ACCESS EXCLUSIVE MODE NOWAIT;

CREATE TEMP TABLE detalle_previo ON COMMIT DROP AS
SELECT id, to_jsonb(d) AS datos FROM public.relevamientos_detalle d;

-- NULL conserva la semantica de los controles anteriores a esta mejora.
ALTER TABLE public.relevamientos_detalle
  ADD COLUMN origen_control text
  CHECK (origen_control IN ('HEREDADO', 'PENDIENTE', 'MANUAL'));

DO $integridad$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_temp.detalle_previo p
    FULL JOIN public.relevamientos_detalle d ON d.id = p.id
    WHERE p.id IS NULL OR d.id IS NULL OR d.origen_control IS NOT NULL
       OR (to_jsonb(d) - 'origen_control') IS DISTINCT FROM p.datos
  ) THEN
    RAISE EXCEPTION 'Se alteraron los controles historicos';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.relevamientos_detalle'::regclass
      AND conname = 'relevamientos_detalle_origen_control_check'
      AND contype = 'c' AND convalidated
  ) THEN
    RAISE EXCEPTION 'Restriccion de origen sin validar';
  END IF;
END;
$integridad$;

COMMIT;
