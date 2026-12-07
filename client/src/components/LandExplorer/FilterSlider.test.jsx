// Fichier: client/src/components/LandExplorer/FilterSlider.test.jsx
// Description: Tests du curseur de filtre, rendu seul : libellé, valeur affichée et bornes du
// contrôle telles que le composant les reçoit.

import React from 'react'
import {render} from '@testing-library/react'
import FilterSlider from './FilterSlider'

// What the slider shows: the label with its value badge, and the attributes of the range input.
const shown = container => {
    const input = container.querySelector('input[type="range"]')
    return {
        label: container.querySelector('label').textContent,
        badge: container.querySelector('.badge').textContent,
        min: input.getAttribute('min'),
        max: input.getAttribute('max'),
        value: input.value,
    }
}

test('renders label value and range bounds', () => {
    const {container} = render(
        <FilterSlider label="Minimum relevance" min={1} max={4} defaultValue={2} apply={jest.fn()}/>
    )

    expect(shown(container)).toEqual({
        label: 'Minimum relevance 2',
        badge: '2',
        min: '1',
        max: '4',
        value: '2',
    })
})

test('omits range bounds when undefined', () => {
    // What the filters receive while the land list carries no bounds
    const {container} = render(
        <FilterSlider label="Maximum depth" min={undefined} max={undefined} defaultValue={2} apply={jest.fn()}/>
    )

    expect(shown(container)).toEqual({
        label: 'Maximum depth 2',
        badge: '2',
        min: null,
        max: null,
        value: '2',
    })
})
