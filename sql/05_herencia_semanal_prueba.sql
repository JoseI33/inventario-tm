BEGIN;
DO $guardia$
BEGIN
  IF current_database() <> 'tmroldan_prueba' THEN
    RAISE EXCEPTION 'Este script solo admite tmroldan_prueba';
  END IF;
END;
$guardia$;

-- NULL conserva la semantica de los controles anteriores a esta mejora.
ALTER TABLE public.relevamientos_detalle
  ADD COLUMN origen_control text
  CHECK (origen_control IN ('HEREDADO', 'PENDIENTE', 'MANUAL'));

COMMIT;
