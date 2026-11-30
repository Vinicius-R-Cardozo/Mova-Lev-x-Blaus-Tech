import LojaLayout from "./(loja)/layout";
import LojaNotFound from "./(loja)/not-found";

/** Endereço que não bate com nenhuma rota: mesma página 404 da loja, com cabeçalho e rodapé. */
export default function NotFound() {
  return (
    <LojaLayout>
      <LojaNotFound />
    </LojaLayout>
  );
}
