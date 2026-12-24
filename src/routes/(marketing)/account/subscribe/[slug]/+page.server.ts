import { displayProducts } from "#lib/data/products.ts"
import { error } from "@sveltejs/kit"
export const entries = () => displayProducts.map(p=>({slug:p.stripe_price_id!}))
export const load = ({params}: {params:{slug:string}}) => {
  const product=displayProducts.find(p=>p.stripe_price_id===params.slug)
  if(!product) throw error(404,"Unknown example product")
  return {product}
}
